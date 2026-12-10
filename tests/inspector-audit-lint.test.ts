import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadCassette, saveCassette } from '../src/cassette.js';
import {
  auditCassette,
  fixCassetteSecrets,
  inspectCassette,
} from '../src/inspector.js';
import { validateCassetteSchema } from '../src/schema-validator.js';
import type { Cassette } from '../src/types.js';

const DEMO_CASSETTE = path.resolve('examples/demo-cassette.yaml');
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-vcr-inspect-'));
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

describe('Inspector, Secret Audit, and MCP Schema Lint', () => {
  it('profiles token usage, bloat warnings, latency stats, and redactions', () => {
    const cassette = loadCassette(DEMO_CASSETTE);
    const report = inspectCassette(cassette, 150);

    expect(report.totalInteractions).toBe(8);
    expect(report.methodCounts['tools/call']).toBe(3);
    expect(report.toolCallCounts['get_weather']).toBe(1);
    expect(report.redactedPlaceholderCount).toBe(3);
    expect(report.toolsListTokens).toBeGreaterThan(50);
    expect(report.bloatWarnings.length).toBeGreaterThan(0);

    // Verify latency stats aggregation when durationMs is present
    const timedCassette: Cassette = {
      ...cassette,
      interactions: cassette.interactions.map((item, idx) => ({
        ...item,
        durationMs: (idx + 1) * 10,
      })),
    };
    const timedReport = inspectCassette(timedCassette);
    expect(timedReport.latencyStats).toEqual({
      count: 8,
      minMs: 10,
      avgMs: 45,
      p95Ms: 80,
      maxMs: 80,
    });
  });

  it('audits cassettes for unredacted secrets and supports --fix remediation', () => {
    const dir = createTempDir();
    const leakyPath = path.join(dir, 'leaky.yaml');

    const cleanDemo = loadCassette(DEMO_CASSETTE);
    expect(auditCassette(cleanDemo).clean).toBe(true);

    const leaky: Cassette = {
      version: 1,
      meta: { recordedAt: '2026-01-01T00:00:00.000Z' },
      interactions: [
        {
          method: 'tools/call',
          request: {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'auth',
              arguments: { apiKey: 'sk-live-leaked1234567890' },
            },
          },
          response: {
            jsonrpc: '2.0',
            id: 1,
            result: {
              content: [
                {
                  type: 'text',
                  text: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig12345678',
                },
              ],
            },
          },
        },
      ],
    };
    saveCassette(leakyPath, leaky);

    const auditBefore = auditCassette(loadCassette(leakyPath));
    expect(auditBefore.clean).toBe(false);
    expect(auditBefore.totalFindings).toBe(2);

    const fixed = fixCassetteSecrets(leakyPath);
    expect(fixed.fixedCount).toBe(2);

    const auditAfter = auditCassette(loadCassette(leakyPath));
    expect(auditAfter.clean).toBe(true);
  });

  it('validates MCP schemas cleanly and catches malformed tool schemas', () => {
    const valid = validateCassetteSchema(loadCassette(DEMO_CASSETTE));
    expect(valid.valid).toBe(true);
    expect(valid.errorCount).toBe(0);

    const invalidCassette: Cassette = {
      version: 1,
      meta: { recordedAt: '2026-01-01T00:00:00.000Z' },
      interactions: [
        {
          method: 'tools/list',
          request: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
          response: {
            jsonrpc: '2.0',
            id: 1,
            result: {
              tools: [
                {
                  name: '',
                  inputSchema: { type: 'string' },
                },
              ],
            },
          },
        },
        {
          method: 'tools/call',
          request: {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'broken' },
          },
          response: {
            jsonrpc: '2.0',
            id: 2,
            result: {
              content: [{ type: 'text' }],
            },
          },
        },
      ],
    };

    const validation = validateCassetteSchema(invalidCassette);
    expect(validation.valid).toBe(false);
    expect(validation.errorCount).toBe(3);
    expect(validation.warningCount).toBe(1);
  });
});
