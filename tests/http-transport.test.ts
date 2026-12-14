import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { loadCassette } from '../src/cassette.js';
import {
  parseSseJsonRpc,
  recordHttpSession,
  replayHttpSession,
} from '../src/http-transport.js';
import { verifySession } from '../src/verifier.js';

const DEMO_HTTP_SERVER = path.resolve('examples/demo-http-server.js');
const DEMO_CASSETTE = path.resolve('examples/demo-cassette.yaml');

const tempDirs: string[] = [];
const spawnedChildren: ChildProcess[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-vcr-http-'));
  tempDirs.push(dir);
  return dir;
}

async function startDemoHttpServer(
  extraArgs: string[] = [],
): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn(
    process.execPath,
    [DEMO_HTTP_SERVER, '--port', '0', ...extraArgs],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    },
  );
  spawnedChildren.push(child);

  const url = await new Promise<string>((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(
      () => reject(new Error('Timed out waiting for demo-http-server')),
      5000,
    );
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const match = /MCP_HTTP_READY (http:\/\/[^\s]+)/.exec(buffer);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`demo-http-server exited early with code ${code}`));
    });
  });

  return {
    url,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        child.once('exit', () => resolve());
        child.kill();
      }),
  };
}

afterEach(async () => {
  while (spawnedChildren.length > 0) {
    const child = spawnedChildren.pop();
    if (child && child.exitCode === null) {
      child.kill();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Streamable HTTP & SSE transport', () => {
  it('parses JSON-RPC messages from SSE event streams', () => {
    const sse = [
      'event: message',
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}',
      '',
      ': heartbeat',
      'data: {"jsonrpc":"2.0","id":2,"result":{"items":[1,2]}}',
      '',
    ].join('\n');

    const msgs = parseSseJsonRpc(sse);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } });
    expect(msgs[1]).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: { items: [1, 2] },
    });
  });

  it('records HTTP proxy traffic with secret redaction and replays offline over HTTP', async () => {
    const dir = createTempDir();
    const cassettePath = path.join(dir, 'http-recorded.yaml');
    const server = await startDemoHttpServer();
    const proxy = await recordHttpSession({
      cassettePath,
      targetUrl: server.url,
      redactKeys: ['city'],
    });

    try {
      const r1 = await fetch(proxy.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'get_weather',
            arguments: { city: 'Berlin', units: 'celsius' },
          },
        }),
      });
      const json1 = (await r1.json()) as {
        result: { structuredContent: { city: string } };
      };
      // Live HTTP response remains unredacted.
      expect(json1.result.structuredContent.city).toBe('Berlin');

      const r2 = await fetch(proxy.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'get_secret_status',
            arguments: { apiKey: 'sk-live-http-secret-123456' },
          },
        }),
      });
      expect(r2.status).toBe(200);
      expect(proxy.getRecordedCount()).toBe(2);
    } finally {
      await proxy.close();
      await server.stop();
    }

    const recorded = loadCassette(cassettePath);
    expect(recorded.interactions).toHaveLength(2);
    expect(typeof recorded.interactions[0]?.durationMs).toBe('number');
    expect(
      (
        recorded.interactions[0]?.request.params as {
          arguments: { city: string };
        }
      ).arguments.city,
    ).toBe('<REDACTED>');
    expect(
      (
        recorded.interactions[1]?.request.params as {
          arguments: { apiKey: string };
        }
      ).arguments.apiKey,
    ).toBe('<REDACTED>');

    // Replay the saved cassette offline over HTTP.
    const replayHandle = await replayHttpSession({
      cassettePath,
      mode: 'fuzzy',
      failOnMiss: true,
    });

    try {
      const health = await fetch(`${replayHandle.url}/health`);
      expect(health.status).toBe(200);

      const replayRes = await fetch(replayHandle.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'http-remap-77',
          method: 'tools/call',
          params: {
            name: 'get_weather',
            arguments: { city: 'Anywhere' },
          },
        }),
      });
      const replayJson = (await replayRes.json()) as {
        id: string;
        result: { structuredContent: { temperature: number } };
      };
      expect(replayJson.id).toBe('http-remap-77');
      expect(replayJson.result.structuredContent.temperature).toBe(22);
    } finally {
      const stats = await replayHandle.close();
      expect(stats.exitCode).toBe(0);
    }
  });

  it('verifies a live HTTP MCP server against demo-cassette and detects HTTP drift', async () => {
    const cleanServer = await startDemoHttpServer();
    try {
      const passSink = new PassThrough();
      const passResult = await verifySession({
        cassettePath: DEMO_CASSETTE,
        targetUrl: cleanServer.url,
        output: passSink,
      });
      expect(passResult.exitCode).toBe(0);
      expect(passResult.passed).toBe(8);
    } finally {
      await cleanServer.stop();
    }

    const driftServer = await startDemoHttpServer(['--drift']);
    try {
      const driftSink = new PassThrough();
      const driftResult = await verifySession({
        cassettePath: DEMO_CASSETTE,
        targetUrl: driftServer.url,
        output: driftSink,
      });
      expect(driftResult.exitCode).toBe(1);
      expect(driftResult.drifted).toBe(2);
    } finally {
      await driftServer.stop();
    }
  });

  it('serves SSE text/event-stream responses when sse=true or Accept requests text/event-stream', async () => {
    const sseReplay = await replayHttpSession({
      cassettePath: DEMO_CASSETTE,
      mode: 'strict',
    });

    try {
      const res = await fetch(sseReplay.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'sse-1',
          method: 'tools/call',
          params: {
            name: 'get_weather',
            arguments: { city: 'Tokyo', units: 'celsius' },
          },
        }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const rawSse = await res.text();
      expect(rawSse).toContain('event: message');
      const parsed = parseSseJsonRpc(rawSse);
      expect(parsed).toHaveLength(1);
      expect((parsed[0] as { id: string }).id).toBe('sse-1');
    } finally {
      await sseReplay.close();
    }

    const forcedSseReplay = await replayHttpSession({
      cassettePath: DEMO_CASSETTE,
      sse: true,
    });
    try {
      const res = await fetch(forcedSseReplay.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'sse-2',
          method: 'tools/list',
          params: {},
        }),
      });
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const parsed = parseSseJsonRpc(await res.text());
      expect(parsed).toHaveLength(1);
    } finally {
      await forcedSseReplay.close();
    }
  });
});
