import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  ChaosEngine,
  parseInjectErrorRules,
  parseTimeoutToolRules,
} from '../src/chaos.js';
import { replaySession } from '../src/replayer.js';

const DEMO_CASSETTE = path.resolve('examples/demo-cassette.yaml');

describe('Chaos & Fault Injection', () => {
  it('parses --inject-error and --timeout-tool rules and validates malformed syntax', () => {
    expect(
      parseInjectErrorRules(['get_weather:-32029:Rate limit exceeded']),
    ).toEqual([
      {
        target: 'get_weather',
        code: -32029,
        message: 'Rate limit exceeded',
      },
    ]);

    expect(parseTimeoutToolRules(['echo:250', '*:50'])).toEqual([
      { target: 'echo', delayMs: 250 },
      { target: '*', delayMs: 50 },
    ]);

    expect(() => parseInjectErrorRules(['bad-rule'])).toThrow();
    expect(() => parseTimeoutToolRules(['echo:notanumber'])).toThrow();
  });

  it('produces reproducible chaos results with a fixed PRNG seed', () => {
    const req = {
      jsonrpc: '2.0' as const,
      id: 1,
      method: 'tools/call',
      params: { name: 'echo', arguments: { message: 'hi' } },
    };

    const runSequence = (seed: number) => {
      const engine = new ChaosEngine({ failRate: 0.5, seed });
      return Array.from({ length: 8 }, () =>
        Boolean(engine.evaluate(req).injectedError),
      );
    };

    expect(runSequence(42)).toEqual(runSequence(42));
  });

  it('injects targeted errors and delays in stdio replaySession', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let rawOut = '';
    output.on('data', (chunk: Buffer) => {
      rawOut += chunk.toString('utf8');
    });

    const promise = replaySession({
      cassettePath: DEMO_CASSETTE,
      mode: 'strict',
      input,
      output,
      chaos: {
        injectErrors: [
          {
            target: 'get_weather',
            code: -32029,
            message: 'Upstream 429 rate limit',
          },
        ],
        timeoutTools: [{ target: 'echo', delayMs: 25 }],
      },
    });

    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'weather-1',
        method: 'tools/call',
        params: {
          name: 'get_weather',
          arguments: { city: 'Tokyo', units: 'celsius' },
        },
      })}\n`,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'echo-1',
        method: 'tools/call',
        params: { name: 'echo', arguments: { message: 'hello mcp-vcr' } },
      })}\n`,
    );
    input.end();

    const start = Date.now();
    const res = await promise;
    const elapsed = Date.now() - start;

    expect(res.exitCode).toBe(0);
    expect(elapsed).toBeGreaterThanOrEqual(20);

    const lines = rawOut
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines[0].id).toBe('weather-1');
    expect(lines[0].error.code).toBe(-32029);
    expect(lines[0].error.message).toBe('Upstream 429 rate limit');
    expect(lines[1].id).toBe('echo-1');
    expect(lines[1].result.structuredContent.echoed).toBe('hello mcp-vcr');
  });

  it('produces deterministic seeded latency jitter via jitterMs', () => {
    const req = {
      jsonrpc: '2.0' as const,
      id: 1,
      method: 'tools/call',
      params: { name: 'echo', arguments: { message: 'hi' } },
    };

    const sampleJitter = (seed: number) => {
      const engine = new ChaosEngine({ jitterMs: 100, seed });
      return Array.from({ length: 5 }, () => engine.evaluate(req).delayMs);
    };

    const run1 = sampleJitter(99);
    const run2 = sampleJitter(99);
    expect(run1).toEqual(run2);
    for (const d of run1) {
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(100);
    }
    expect(new Set(run1).size).toBeGreaterThan(1);
    expect(() => new ChaosEngine({ jitterMs: -1 })).toThrow();
  });
});
