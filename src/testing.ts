import { PassThrough } from 'node:stream';
import {
  LineBufferedJsonRpcParser,
  isJsonRpcResponse,
  serializeIdKey,
  serializeJsonRpc,
} from './framing.js';
import { replaySession } from './replayer.js';
import type {
  Cassette,
  ChaosOptions,
  JsonRpcRequest,
  JsonRpcResponse,
  MatchMode,
  ReplayResult,
  VerifyOptions,
  VerifyResult,
} from './types.js';
import { verifySession } from './verifier.js';

export interface ReplayClientOptions {
  cassettePath?: string;
  cassette?: Cassette;
  mode?: MatchMode;
  latencyMs?: number;
  failOnMiss?: boolean;
  chaos?: ChaosOptions;
}

export interface ReplayTestClient {
  request(
    method: string,
    params?: Record<string, unknown> | unknown[],
  ): Promise<JsonRpcResponse>;
  callTool(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<JsonRpcResponse>;
  listTools(): Promise<JsonRpcResponse>;
  listResources(): Promise<JsonRpcResponse>;
  readResource(uri: string): Promise<JsonRpcResponse>;
  getPrompt(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<JsonRpcResponse>;
  close(): Promise<ReplayResult>;
}

/**
 * In-memory deterministic MCP replay client for Vitest / Node tests.
 */
export function createReplayClient(
  options: ReplayClientOptions,
): ReplayTestClient {
  const input = new PassThrough();
  const output = new PassThrough();
  const parser = new LineBufferedJsonRpcParser();

  let nextId = 1;
  let closed = false;

  const pending = new Map<
    string,
    {
      resolve: (res: JsonRpcResponse) => void;
      reject: (err: Error) => void;
    }
  >();

  output.on('data', (chunk: Buffer | string) => {
    for (const item of parser.push(chunk)) {
      if (item.message && isJsonRpcResponse(item.message)) {
        const key = serializeIdKey(item.message.id);
        const waiter = pending.get(key);
        if (waiter) {
          pending.delete(key);
          waiter.resolve(item.message);
        }
      }
    }
  });

  const sessionPromise = replaySession({
    cassettePath: options.cassettePath,
    cassette: options.cassette,
    mode: options.mode,
    latencyMs: options.latencyMs,
    failOnMiss: options.failOnMiss,
    chaos: options.chaos,
    input,
    output,
  });

  const send = (
    method: string,
    params?: Record<string, unknown> | unknown[],
  ): Promise<JsonRpcResponse> => {
    if (closed) {
      return Promise.reject(new Error('ReplayTestClient is already closed'));
    }
    const id = nextId++;
    const req: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      pending.set(serializeIdKey(id), { resolve, reject });
      input.write(serializeJsonRpc(req));
    });
  };

  return {
    request: send,
    callTool: (name, args = {}) =>
      send('tools/call', { name, arguments: args }),
    listTools: () => send('tools/list', {}),
    listResources: () => send('resources/list', {}),
    readResource: (uri) => send('resources/read', { uri }),
    getPrompt: (name, args = {}) =>
      send('prompts/get', { name, arguments: args }),
    close: async () => {
      if (!closed) {
        closed = true;
        input.end();
      }
      return sessionPromise;
    },
  };
}

/**
 * Runs an async test callback against an in-memory replay client and guarantees
 * clean teardown (and optional failOnMiss assertion) when the callback finishes.
 */
export async function withCassette<T>(
  options: ReplayClientOptions,
  fn: (client: ReplayTestClient) => Promise<T>,
): Promise<T> {
  const client = createReplayClient(options);
  let callbackError: unknown;
  let resultValue: T | undefined;

  try {
    resultValue = await fn(client);
  } catch (err) {
    callbackError = err;
  }

  const replayResult = await client.close();
  if (callbackError !== undefined) {
    throw callbackError;
  }
  if (options.failOnMiss && replayResult.exitCode !== 0) {
    throw new Error(
      `Replay session had ${replayResult.missedRequests} missed request(s) (failOnMiss=true)`,
    );
  }

  return resultValue as T;
}

/**
 * Verifies a live stdio or HTTP MCP server against a cassette and throws a
 * detailed error on drift. Designed for Vitest / CI test suites.
 */
export async function assertCassetteMatch(
  options: Omit<VerifyOptions, 'output'>,
): Promise<VerifyResult> {
  const sink = new PassThrough();
  const result = await verifySession({
    ...options,
    output: sink,
  });

  if (result.exitCode !== 0) {
    const details = result.results
      .filter((r) => !r.passed)
      .map((r) => {
        if (r.error) return `- #${r.index + 1} ${r.label}: ${r.error}`;
        const diffs = r.diffs
          .map(
            (d) =>
              `  ${d.path} [${d.kind}] expected=${JSON.stringify(d.expected)} actual=${JSON.stringify(d.actual)}`,
          )
          .join('\n');
        return `- #${r.index + 1} ${r.label}:\n${diffs}`;
      })
      .join('\n');

    throw new Error(
      `MCP cassette drift detected (${result.drifted}/${result.total} failed):\n${details}`,
    );
  }

  return result;
}

export interface MatcherTarget {
  command?: string;
  args?: string[];
  targetUrl?: string;
  ignoreFields?: string[];
  validateSchema?: boolean;
}

/**
 * Custom Vitest/Jest matcher:
 *   expect.extend(mcpVcrMatchers)
 *   await expect({ command: 'node', args: ['server.js'] }).toMatchMcpCassette('cassette.yaml')
 */
export const mcpVcrMatchers = {
  async toMatchMcpCassette(
    received: MatcherTarget,
    cassettePath: string,
  ): Promise<{ pass: boolean; message: () => string }> {
    const sink = new PassThrough();
    const result = await verifySession({
      cassettePath,
      command: received.command,
      args: received.args,
      targetUrl: received.targetUrl,
      ignoreFields: received.ignoreFields,
      validateSchema: received.validateSchema,
      output: sink,
    });

    return {
      pass: result.exitCode === 0,
      message: () =>
        result.exitCode === 0
          ? `Expected MCP server not to match cassette ${cassettePath}`
          : `Expected MCP server to match cassette ${cassettePath}, but ${result.drifted}/${result.total} interactions drifted.`,
    };
  },
};
