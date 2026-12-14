import pc from 'picocolors';
import { loadCassette, saveCassette } from './cassette.js';
import {
  LineBufferedJsonRpcParser,
  isJsonRpcResponse,
  serializeIdKey,
  serializeJsonRpc,
} from './framing.js';
import { HttpMcpClient } from './http-transport.js';
import { createRedactor } from './redactor.js';
import { writeVerifyReport } from './reporters.js';
import { validateInteractionSchema } from './schema-validator.js';
import { spawnMcpServer, terminateChild, type SpawnedMcpChild } from './spawn.js';
import type {
  Cassette,
  CassetteInteraction,
  DiffEntry,
  DiffOptions,
  JsonRpcRequest,
  JsonRpcResponse,
  VerifyInteractionResult,
  VerifyOptions,
  VerifyResult,
} from './types.js';

function cloneAndStrip(
  value: unknown,
  ignoreFieldSet: Set<string>,
  currentPath = '',
): unknown {
  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      cloneAndStrip(item, ignoreFieldSet, `${currentPath}[${idx}]`),
    );
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      const nextPath = currentPath ? `${currentPath}.${key}` : key;
      if (ignoreFieldSet.has(key) || ignoreFieldSet.has(nextPath)) {
        continue;
      }
      out[key] = cloneAndStrip(entry, ignoreFieldSet, nextPath);
    }
    return out;
  }
  return value;
}

export function stripIgnoredFields(
  value: unknown,
  ignoreFields: string[] = [],
): unknown {
  const ignoreSet = new Set<string>(['id']);
  for (const field of ignoreFields) {
    const trimmed = field.trim();
    if (trimmed) {
      ignoreSet.add(trimmed);
    }
  }
  return cloneAndStrip(value, ignoreSet);
}

function typeLabel(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

export function computeDiff(
  expected: unknown,
  actual: unknown,
  currentPath = '$',
): DiffEntry[] {
  if (Object.is(expected, actual)) {
    return [];
  }

  const expectedType = typeLabel(expected);
  const actualType = typeLabel(actual);

  if (expectedType !== actualType) {
    return [
      {
        path: currentPath,
        kind: 'type_mismatch',
        expected,
        actual,
      },
    ];
  }

  if (Array.isArray(expected) && Array.isArray(actual)) {
    const diffs: DiffEntry[] = [];
    if (expected.length !== actual.length) {
      diffs.push({
        path: `${currentPath}.length`,
        kind: 'array_length',
        expected: expected.length,
        actual: actual.length,
      });
    }
    const minLen = Math.min(expected.length, actual.length);
    for (let i = 0; i < minLen; i++) {
      diffs.push(
        ...computeDiff(expected[i], actual[i], `${currentPath}[${i}]`),
      );
    }
    return diffs;
  }

  if (
    typeof expected === 'object' &&
    expected !== null &&
    typeof actual === 'object' &&
    actual !== null
  ) {
    const expRecord = expected as Record<string, unknown>;
    const actRecord = actual as Record<string, unknown>;
    const allKeys = new Set([
      ...Object.keys(expRecord),
      ...Object.keys(actRecord),
    ]);
    const diffs: DiffEntry[] = [];

    for (const key of Array.from(allKeys).sort()) {
      const nextPath = `${currentPath}.${key}`;
      const hasExp = Object.prototype.hasOwnProperty.call(expRecord, key);
      const hasAct = Object.prototype.hasOwnProperty.call(actRecord, key);

      if (hasExp && !hasAct) {
        diffs.push({
          path: nextPath,
          kind: 'missing_key',
          expected: expRecord[key],
        });
        continue;
      }
      if (!hasExp && hasAct) {
        diffs.push({
          path: nextPath,
          kind: 'extra_key',
          actual: actRecord[key],
        });
        continue;
      }
      diffs.push(...computeDiff(expRecord[key], actRecord[key], nextPath));
    }

    return diffs;
  }

  return [
    {
      path: currentPath,
      kind: 'value_mismatch',
      expected,
      actual,
    },
  ];
}

function formatInteractionLabel(interaction: CassetteInteraction): string {
  const params = interaction.request.params;
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    if (typeof params['name'] === 'string') {
      return `${interaction.method} (${params['name']})`;
    }
    if (typeof params['uri'] === 'string') {
      return `${interaction.method} (${params['uri']})`;
    }
  }
  return interaction.method;
}

function formatValue(value: unknown): string {
  return JSON.stringify(value);
}

export function formatDiffReport(result: VerifyResult): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(pc.bold(`mcp-vcr verify (${result.total} interactions)`));
  lines.push('');

  for (const item of result.results) {
    if (item.passed) {
      lines.push(
        `  ${pc.green('PASS')} ${pc.dim(`#${item.index + 1}`)} ${item.label}`,
      );
      continue;
    }

    lines.push(
      `  ${pc.red('FAIL')} ${pc.dim(`#${item.index + 1}`)} ${pc.bold(item.label)}`,
    );

    if (item.error) {
      lines.push(`    ${pc.red(`Error: ${item.error}`)}`);
    }

    for (const diff of item.diffs) {
      lines.push(`    ${pc.yellow(diff.path)} ${pc.dim(`[${diff.kind}]`)}`);
      if (diff.kind !== 'extra_key') {
        lines.push(`      ${pc.red(`- expected: ${formatValue(diff.expected)}`)}`);
      }
      if (diff.kind !== 'missing_key') {
        lines.push(`      ${pc.green(`+ actual:   ${formatValue(diff.actual)}`)}`);
      }
    }
  }

  lines.push('');
  const summary =
    result.updated !== undefined && result.updated > 0
      ? pc.cyan(
          `Updated ${result.updated} cassette interaction(s) (${result.passed}/${result.total} passed).`,
        )
      : result.exitCode === 0
        ? pc.green(`All ${result.passed}/${result.total} interactions matched.`)
        : pc.red(
            `Drift detected: ${result.drifted} of ${result.total} interactions drifted.`,
          );
  lines.push(summary);
  lines.push('');

  return lines.join('\n');
}

class LiveServerClient {
  private readonly child: SpawnedMcpChild;
  private readonly parser = new LineBufferedJsonRpcParser();
  private readonly pending = new Map<
    string,
    {
      resolve: (response: JsonRpcResponse) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private closedError: Error | null = null;

  constructor(child: SpawnedMcpChild) {
    this.child = child;

    child.stdout.on('data', (chunk: Buffer | string) => {
      for (const item of this.parser.push(chunk)) {
        if (item.message && isJsonRpcResponse(item.message)) {
          const key = serializeIdKey(item.message.id);
          const waiter = this.pending.get(key);
          if (waiter) {
            clearTimeout(waiter.timer);
            this.pending.delete(key);
            waiter.resolve(item.message);
          }
        }
      }
    });

    child.once('error', (err) => {
      this.failAll(err);
    });

    child.once('exit', (code, signal) => {
      this.failAll(
        new Error(
          `MCP server exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
        ),
      );
    });
  }

  private failAll(err: Error) {
    this.closedError = err;
    for (const [key, waiter] of this.pending.entries()) {
      clearTimeout(waiter.timer);
      this.pending.delete(key);
      waiter.reject(err);
    }
  }

  async sendRequest(
    request: JsonRpcRequest,
    timeoutMs: number,
  ): Promise<JsonRpcResponse> {
    if (this.closedError) {
      throw this.closedError;
    }

    const key = serializeIdKey(request.id);
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(
          new Error(
            `Timed out after ${timeoutMs}ms waiting for response to ${request.method}`,
          ),
        );
      }, timeoutMs);

      this.pending.set(key, { resolve, reject, timer });
      this.child.stdin.write(serializeJsonRpc(request));
    });
  }

  sendNotification(method: string, params?: Record<string, unknown>): void {
    if (this.closedError || this.child.stdin.destroyed) {
      return;
    }
    this.child.stdin.write(
      serializeJsonRpc({
        jsonrpc: '2.0',
        method,
        ...(params ? { params } : {}),
      }),
    );
  }
}

export async function verifySession(
  options: VerifyOptions,
): Promise<VerifyResult> {
  const cassette =
    options.cassette ??
    (options.cassettePath ? loadCassette(options.cassettePath) : undefined);

  if (!cassette) {
    throw new Error('verifySession requires either cassette or cassettePath');
  }

  const ignoreFields = options.ignoreFields ?? [];
  const timeoutMs = options.timeoutMs ?? 10_000;
  const output = options.output ?? process.stdout;
  const update = options.update ?? false;
  const validateSchema = options.validateSchema ?? false;
  const redactor = createRedactor(cassette.meta.redactKeys ?? []);

  let child: SpawnedMcpChild | undefined;
  let client: {
    sendRequest: (
      request: JsonRpcRequest,
      timeout: number,
    ) => Promise<JsonRpcResponse>;
    sendNotification: (
      method: string,
      params?: Record<string, unknown>,
    ) => void | Promise<void>;
  };

  if (options.targetUrl) {
    client = new HttpMcpClient(options.targetUrl);
  } else if (options.command) {
    child = spawnMcpServer(options.command, options.args ?? []);
    client = new LiveServerClient(child);
  } else {
    throw new Error('verifySession requires either command or targetUrl');
  }

  const results: VerifyInteractionResult[] = [];
  let updatedCount = 0;

  try {
    for (let i = 0; i < cassette.interactions.length; i++) {
      const interaction = cassette.interactions[i];
      if (!interaction) continue;

      const label = formatInteractionLabel(interaction);
      const liveRequest: JsonRpcRequest = {
        ...interaction.request,
        id: i + 1,
      };

      try {
        const liveResponse = await client.sendRequest(liveRequest, timeoutMs);

        if (interaction.method === 'initialize') {
          await client.sendNotification('notifications/initialized');
        }

        const redactedLive = redactor.redact(liveResponse);
        const expectedClean = stripIgnoredFields(
          interaction.response,
          ignoreFields,
        );
        const actualClean = stripIgnoredFields(redactedLive, ignoreFields);
        const diffs = computeDiff(expectedClean, actualClean);

        let schemaErrorText: string | undefined;
        if (validateSchema) {
          const schemaIssues = validateInteractionSchema(
            {
              method: interaction.method,
              request: interaction.request,
              response: redactedLive,
            },
            i,
          ).filter((issue) => issue.severity === 'error');
          if (schemaIssues.length > 0) {
            schemaErrorText = schemaIssues
              .map((s) => `${s.path}: ${s.message}`)
              .join('; ');
          }
        }

        if (update && diffs.length > 0 && !schemaErrorText) {
          const updatedResponse = structuredClone(redactedLive);
          updatedResponse.id = interaction.request.id;
          interaction.response = updatedResponse;
          updatedCount++;
          results.push({
            index: i,
            method: interaction.method,
            label,
            passed: true,
            diffs: [],
          });
          continue;
        }

        const passed = diffs.length === 0 && !schemaErrorText;
        results.push({
          index: i,
          method: interaction.method,
          label,
          passed,
          diffs,
          ...(schemaErrorText ? { error: `Schema violation: ${schemaErrorText}` } : {}),
        });
      } catch (err) {
        results.push({
          index: i,
          method: interaction.method,
          label,
          passed: false,
          diffs: [],
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    if (child) {
      await terminateChild(child);
    }
  }

  if (update && updatedCount > 0 && options.cassettePath) {
    saveCassette(options.cassettePath, cassette);
  }

  const passed = results.filter((r) => r.passed).length;
  const drifted = results.length - passed;
  const verifyResult: VerifyResult = {
    total: results.length,
    passed,
    drifted,
    ...(update ? { updated: updatedCount } : {}),
    exitCode: drifted === 0 ? 0 : 1,
    results,
  };

  writeVerifyReport(verifyResult, {
    format: options.format,
    reportFile: options.reportFile,
    githubSummary: options.githubSummary,
    output,
    textFormatter: formatDiffReport,
  });
  return verifyResult;
}

/**
 * Offline cassette-to-cassette diff (compares two recorded cassettes without spawning a server).
 */
export function diffCassettes(options: DiffOptions): VerifyResult {
  const left: Cassette | undefined =
    options.left ??
    (options.leftPath ? loadCassette(options.leftPath) : undefined);
  const right: Cassette | undefined =
    options.right ??
    (options.rightPath ? loadCassette(options.rightPath) : undefined);

  if (!left || !right) {
    throw new Error('diffCassettes requires both left/leftPath and right/rightPath');
  }

  const ignoreFields = options.ignoreFields ?? [];
  const output = options.output ?? process.stdout;
  const maxLen = Math.max(left.interactions.length, right.interactions.length);
  const results: VerifyInteractionResult[] = [];

  for (let i = 0; i < maxLen; i++) {
    const exp = left.interactions[i];
    const act = right.interactions[i];

    if (!exp && act) {
      results.push({
        index: i,
        method: act.method,
        label: formatInteractionLabel(act),
        passed: false,
        diffs: [],
        error: `Extra interaction #${i + 1} present only in right cassette`,
      });
      continue;
    }

    if (exp && !act) {
      results.push({
        index: i,
        method: exp.method,
        label: formatInteractionLabel(exp),
        passed: false,
        diffs: [],
        error: `Missing interaction #${i + 1} in right cassette`,
      });
      continue;
    }

    if (!exp || !act) continue;

    const label = formatInteractionLabel(exp);
    const diffs: DiffEntry[] = [];

    if (exp.method !== act.method) {
      diffs.push({
        path: '$.method',
        kind: 'value_mismatch',
        expected: exp.method,
        actual: act.method,
      });
    }

    diffs.push(
      ...computeDiff(
        stripIgnoredFields(exp.request, ignoreFields),
        stripIgnoredFields(act.request, ignoreFields),
        '$.request',
      ),
      ...computeDiff(
        stripIgnoredFields(exp.response, ignoreFields),
        stripIgnoredFields(act.response, ignoreFields),
        '$.response',
      ),
    );

    results.push({
      index: i,
      method: exp.method,
      label,
      passed: diffs.length === 0,
      diffs,
    });
  }

  const passed = results.filter((r) => r.passed).length;
  const drifted = results.length - passed;
  const diffResult: VerifyResult = {
    total: results.length,
    passed,
    drifted,
    exitCode: drifted === 0 ? 0 : 1,
    results,
  };

  writeVerifyReport(diffResult, {
    format: options.format,
    reportFile: options.reportFile,
    githubSummary: options.githubSummary,
    output,
    textFormatter: formatDiffReport,
  });

  return diffResult;
}
