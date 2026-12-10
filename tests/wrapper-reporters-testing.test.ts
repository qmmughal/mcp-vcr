import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';

declare module 'vitest' {
  interface Assertion<T> {
    toMatchMcpCassette(cassettePath: string): Promise<T>;
  }
}
import { loadCassette, saveCassette } from '../src/cassette.js';
import {
  formatVerifyJson,
  formatVerifyJunit,
  formatVerifyMarkdown,
} from '../src/reporters.js';
import {
  assertCassetteMatch,
  createReplayClient,
  mcpVcrMatchers,
} from '../src/testing.js';
import { startUiServer } from '../src/ui-server.js';
import { verifySession } from '../src/verifier.js';
import { unwrapClientConfig, wrapClientConfig } from '../src/wrapper.js';

expect.extend(mcpVcrMatchers);

const DEMO_SERVER = path.resolve('examples/demo-server.js');
const DEMO_CASSETTE = path.resolve('examples/demo-cassette.yaml');
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-vcr-suite-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Wrapper, Snapshot Update, Reporters, Testing API, and UI Server', () => {
  it('wraps and unwraps Claude Desktop / Cursor MCP configs cleanly', () => {
    const dir = createTempDir();
    const configPath = path.join(dir, 'claude_desktop_config.json');
    const cassettePath = path.join(dir, 'session.yaml');

    fs.writeFileSync(
      configPath,
      JSON.stringify(
        {
          mcpServers: {
            weather: {
              command: 'node',
              args: ['server.js', '--flag'],
              env: { API_KEY: '123' },
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    wrapClientConfig({
      configPath,
      serverName: 'weather',
      cassettePath,
      redactKeys: ['apiKey'],
      strict: true,
    });

    const wrapped = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(wrapped.mcpServers.weather.command).toBe('npx');
    expect(wrapped.mcpServers.weather.args).toEqual([
      '-y',
      'mcp-vcr',
      'record',
      '--cassette',
      cassettePath,
      '--redact',
      'apiKey',
      '--strict',
      '--',
      'node',
      'server.js',
      '--flag',
    ]);
    expect(wrapped.mcpServers.weather._mcpVcrOriginal).toEqual({
      command: 'node',
      args: ['server.js', '--flag'],
    });

    // Double-wrap protection
    expect(() =>
      wrapClientConfig({ configPath, serverName: 'weather', cassettePath }),
    ).toThrow();

    unwrapClientConfig({ configPath, serverName: 'weather' });
    const restored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(restored.mcpServers.weather.command).toBe('node');
    expect(restored.mcpServers.weather.args).toEqual(['server.js', '--flag']);
    expect(restored.mcpServers.weather._mcpVcrOriginal).toBeUndefined();
  });

  it('updates drifted cassettes in place with verify --update and validates schema', async () => {
    const dir = createTempDir();
    const cassettePath = path.join(dir, 'updatable.yaml');
    const base = loadCassette(DEMO_CASSETTE);
    saveCassette(cassettePath, base);

    const sink1 = new PassThrough();
    const updateRes = await verifySession({
      cassettePath,
      command: process.execPath,
      args: [DEMO_SERVER, '--drift'],
      update: true,
      validateSchema: true,
      output: sink1,
    });

    expect(updateRes.exitCode).toBe(0);
    expect(updateRes.updated).toBe(2);

    // Re-verifying against --drift now passes because cassette was updated.
    const sink2 = new PassThrough();
    const reverifyRes = await verifySession({
      cassettePath,
      command: process.execPath,
      args: [DEMO_SERVER, '--drift'],
      validateSchema: true,
      output: sink2,
    });
    expect(reverifyRes.exitCode).toBe(0);
    expect(reverifyRes.passed).toBe(8);
  });

  it('formats verification results as Markdown, JUnit XML, and JSON', async () => {
    const sink = new PassThrough();
    const driftRes = await verifySession({
      cassettePath: DEMO_CASSETTE,
      command: process.execPath,
      args: [DEMO_SERVER, '--drift'],
      output: sink,
    });

    const md = formatVerifyMarkdown(driftRes);
    expect(md).toContain('| # | Interaction | Status | Details |');
    expect(md).toContain('```diff');

    const junit = formatVerifyJunit(driftRes);
    expect(junit).toContain('<testsuites tests="8" failures="2">');
    expect(junit).toContain('<failure message=');

    const json = JSON.parse(formatVerifyJson(driftRes));
    expect(json.drifted).toBe(2);
  });

  it('provides in-memory replay client and assertion helpers via mcp-vcr/testing', async () => {
    const client = createReplayClient({
      cassettePath: DEMO_CASSETTE,
      mode: 'strict',
      failOnMiss: true,
    });

    const tools = await client.listTools();
    expect('result' in tools).toBe(true);

    const weather = await client.callTool('get_weather', {
      city: 'Tokyo',
      units: 'celsius',
    });
    expect('result' in weather).toBe(true);

    const summary = await client.close();
    expect(summary.exitCode).toBe(0);
    expect(summary.matchedRequests).toBe(2);

    const pass = await assertCassetteMatch({
      cassettePath: DEMO_CASSETTE,
      command: process.execPath,
      args: [DEMO_SERVER],
    });
    expect(pass.passed).toBe(8);

    await expect(
      assertCassetteMatch({
        cassettePath: DEMO_CASSETTE,
        command: process.execPath,
        args: [DEMO_SERVER, '--drift'],
      }),
    ).rejects.toThrow(/drift detected/i);

    await expect({
      command: process.execPath,
      args: [DEMO_SERVER],
    }).toMatchMcpCassette(DEMO_CASSETTE);
  });

  it('serves interactive cassette UI and JSON APIs including side-by-side diff', async () => {
    const dir = createTempDir();
    const mutatedPath = path.join(dir, 'mutated.yaml');
    const mutated = loadCassette(DEMO_CASSETTE);
    mutated.interactions[0]!.method = 'initialize';
    (
      mutated.interactions[3]!.response as {
        result: { structuredContent: { temperature: number } };
      }
    ).result.structuredContent.temperature = 99;
    saveCassette(mutatedPath, mutated);

    const ui = await startUiServer({
      cassettePath: DEMO_CASSETTE,
      comparePath: mutatedPath,
      port: 0,
    });

    try {
      const htmlRes = await fetch(ui.url);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('mcp-vcr');

      const inspectRes = await fetch(`${ui.url}/api/inspect`);
      const inspectJson = (await inspectRes.json()) as {
        totalInteractions: number;
      };
      expect(inspectJson.totalInteractions).toBe(8);

      const diffRes = await fetch(`${ui.url}/api/diff`);
      const diffJson = (await diffRes.json()) as {
        enabled: boolean;
        diffs: Array<{ path: string }>;
      };
      expect(diffJson.enabled).toBe(true);
      expect(diffJson.diffs.length).toBeGreaterThan(0);
    } finally {
      await ui.close();
    }
  });
});
