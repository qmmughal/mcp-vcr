import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { loadCassette } from '../src/cassette.js';
import { recordSession } from '../src/recorder.js';
import { replaySession } from '../src/replayer.js';
import { verifySession } from '../src/verifier.js';

const DEMO_SERVER = path.resolve('examples/demo-server.js');
const DEMO_CASSETTE = path.resolve('examples/demo-cassette.yaml');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-vcr-test-'));
  tempDirs.push(dir);
  return dir;
}

function collectStreamOutput(stream: PassThrough): () => string {
  let buf = '';
  stream.on('data', (chunk: Buffer | string) => {
    buf += chunk.toString();
  });
  return () => buf;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('mcp-vcr end-to-end integration', () => {
  it('records live MCP server traffic, redacts secrets, and forwards raw unredacted responses', async () => {
    const dir = createTempDir();
    const cassettePath = path.join(dir, 'recorded.yaml');

    const input = new PassThrough();
    const output = new PassThrough();
    const getOutput = collectStreamOutput(output);

    const recordPromise = recordSession({
      cassettePath,
      command: process.execPath,
      args: [DEMO_SERVER],
      redactKeys: ['city'],
      strict: true,
      input,
      output,
      registerSignalHandlers: false,
    });

    const requests = [
      {
        jsonrpc: '2.0',
        id: 'init-1',
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {} },
      },
      {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_weather',
          arguments: { city: 'London', units: 'celsius' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'get_secret_status',
          arguments: { apiKey: 'sk-live-secret987654321' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'resources/read',
        params: { uri: 'demo://docs/readme' },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'prompts/get',
        params: { name: 'summarize', arguments: { topic: 'VCR' } },
      },
    ];

    // Send messages in split chunks to test framing through the proxy.
    const wire = `${requests.map((r) => JSON.stringify(r)).join('\n')}\n`;
    input.write(wire.slice(0, Math.floor(wire.length / 2)));
    input.write(wire.slice(Math.floor(wire.length / 2)));
    input.end();

    const result = await recordPromise;
    expect(result.exitCode).toBe(0);
    expect(result.recordedCount).toBe(6);

    // Live forwarded stdout must NOT be redacted.
    const liveLines = getOutput()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(liveLines).toHaveLength(6);
    expect(liveLines[3].result.metadata.token).toBe('sk-demo-1234567890abcdef');

    // Recorded cassette MUST have default and custom secrets redacted.
    const cassette = loadCassette(cassettePath);
    expect(cassette.interactions).toHaveLength(6);
    const weatherInteraction = cassette.interactions[2];
    expect(
      (
        weatherInteraction?.request.params as {
          arguments: { city: string };
        }
      ).arguments.city,
    ).toBe('<REDACTED>');

    const secretInteraction = cassette.interactions[3];
    expect(
      (
        secretInteraction?.request.params as {
          arguments: { apiKey: string };
        }
      ).arguments.apiKey,
    ).toBe('<REDACTED>');
    expect(
      (secretInteraction?.response as { result: { metadata: { token: string } } })
        .result.metadata.token,
    ).toBe('<REDACTED>');
  });

  it('replays recorded cassette in strict & fuzzy modes with ID remapping and fail-on-miss', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const getOutput = collectStreamOutput(output);

    const replayPromise = replaySession({
      cassettePath: DEMO_CASSETTE,
      mode: 'strict',
      latencyMs: 15,
      failOnMiss: true,
      input,
      output,
    });

    // Reordered argument keys + distinct request IDs + notification (ignored).
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'custom-req-99',
        method: 'tools/call',
        params: {
          arguments: { units: 'celsius', city: 'Tokyo' },
          name: 'get_weather',
        },
      })}\n`,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 404,
        method: 'tools/call',
        params: { name: 'get_weather', arguments: { city: 'Mars' } },
      })}\n`,
    );
    input.end();

    const start = Date.now();
    const result = await replayPromise;
    const elapsed = Date.now() - start;

    expect(elapsed).toBeGreaterThanOrEqual(10);
    expect(result.totalRequests).toBe(2);
    expect(result.matchedRequests).toBe(1);
    expect(result.missedRequests).toBe(1);
    expect(result.exitCode).toBe(1);

    const responses = getOutput()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(responses).toHaveLength(2);
    expect(responses[0].id).toBe('custom-req-99');
    expect(responses[0].result.structuredContent.temperature).toBe(22);
    expect(responses[1].id).toBe(404);
    expect(responses[1].error.code).toBe(-32602);
  });

  it('replays dynamic arguments in fuzzy mode cleanly', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const getOutput = collectStreamOutput(output);

    const replayPromise = replaySession({
      cassettePath: DEMO_CASSETTE,
      mode: 'fuzzy',
      failOnMiss: true,
      input,
      output,
    });

    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'fuzzy-1',
        method: 'tools/call',
        params: {
          name: 'echo',
          arguments: { message: 'dynamic-uuid-1234', ts: Date.now() },
        },
      })}\n`,
    );
    input.end();

    const result = await replayPromise;
    expect(result.exitCode).toBe(0);
    expect(result.matchedRequests).toBe(1);

    const parsed = JSON.parse(getOutput().trim());
    expect(parsed.id).toBe('fuzzy-1');
    expect(parsed.result.structuredContent.echoed).toBe('hello mcp-vcr');
  });

  it('verifies demo-cassette against demo-server (pass) and detects drift (exit 1)', async () => {
    const passOutput = new PassThrough();
    const getPassText = collectStreamOutput(passOutput);

    const passResult = await verifySession({
      cassettePath: DEMO_CASSETTE,
      command: process.execPath,
      args: [DEMO_SERVER],
      output: passOutput,
    });

    expect(passResult.exitCode).toBe(0);
    expect(passResult.passed).toBe(8);
    expect(passResult.drifted).toBe(0);
    expect(getPassText()).toContain('8/8 interactions matched');

    const driftOutput = new PassThrough();
    const getDriftText = collectStreamOutput(driftOutput);

    const driftResult = await verifySession({
      cassettePath: DEMO_CASSETTE,
      command: process.execPath,
      args: [DEMO_SERVER, '--drift'],
      output: driftOutput,
    });

    expect(driftResult.exitCode).toBe(1);
    expect(driftResult.drifted).toBe(2); // tools/list description + get_weather output
    expect(getDriftText()).toContain('Drift detected');
  });

  it('supports --ignore-fields in verify mode for volatile server timestamps', async () => {
    const failOutput = new PassThrough();
    const withoutIgnore = await verifySession({
      cassettePath: DEMO_CASSETTE,
      command: process.execPath,
      args: [DEMO_SERVER, '--volatile'],
      output: failOutput,
    });
    expect(withoutIgnore.exitCode).toBe(1);

    const passOutput = new PassThrough();
    const withIgnore = await verifySession({
      cassettePath: DEMO_CASSETTE,
      command: process.execPath,
      args: [DEMO_SERVER, '--volatile'],
      ignoreFields: ['timestamp', 'text'],
      output: passOutput,
    });
    expect(withIgnore.exitCode).toBe(0);
  });
});
