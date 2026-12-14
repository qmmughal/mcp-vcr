import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { saveCassette, loadCassette } from './cassette.js';
import { ChaosEngine } from './chaos.js';
import {
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcResponse,
} from './framing.js';
import { CassetteMatcher, canonicalize } from './matcher.js';
import { createRedactor } from './redactor.js';
import {
  RECORDABLE_MCP_METHODS,
  type Cassette,
  type CassetteInteraction,
  type HttpRecordOptions,
  type HttpReplayOptions,
  type JsonRpcErrorResponse,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type ReplayResult,
} from './types.js';

const RECORDABLE_SET = new Set<string>(RECORDABLE_MCP_METHODS);

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extracts JSON-RPC messages from a `text/event-stream` (SSE) payload.
 */
export function parseSseJsonRpc(sseText: string): JsonRpcMessage[] {
  const messages: JsonRpcMessage[] = [];
  const normalized = sseText.replace(/\r\n/g, '\n');
  const events = normalized.split('\n\n');

  for (const event of events) {
    const dataLines: string[] = [];
    for (const line of event.split('\n')) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\n').trim();
    if (!payload) continue;
    try {
      const parsed: unknown = JSON.parse(payload);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'object' && item !== null) {
            messages.push(item as JsonRpcMessage);
          }
        }
      } else if (typeof parsed === 'object' && parsed !== null) {
        messages.push(parsed as JsonRpcMessage);
      }
    } catch {
      // Ignore non-JSON SSE control events (comments, pings, endpoint strings).
    }
  }

  return messages;
}

function parseJsonBodyMessages(raw: string): JsonRpcMessage[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parsed: unknown = JSON.parse(trimmed);
  if (Array.isArray(parsed)) {
    return parsed.filter(
      (item): item is JsonRpcMessage => typeof item === 'object' && item !== null,
    );
  }
  if (typeof parsed === 'object' && parsed !== null) {
    return [parsed as JsonRpcMessage];
  }
  return [];
}

function buildTargetUrl(baseUrl: string, reqUrl?: string): string {
  if (!reqUrl || reqUrl === '/') {
    return baseUrl;
  }
  const base = new URL(baseUrl);
  const incoming = new URL(reqUrl, base.origin);
  if (base.pathname === '/' || base.pathname === '') {
    base.pathname = incoming.pathname;
  } else if (incoming.pathname !== base.pathname && incoming.pathname !== '/') {
    base.pathname = incoming.pathname;
  }
  if (incoming.search) {
    base.search = incoming.search;
  }
  return base.toString();
}

export interface HttpProxyHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
  getRecordedCount: () => number;
}

/**
 * Starts a transparent Streamable HTTP / SSE MCP recording proxy.
 */
export async function recordHttpSession(
  options: HttpRecordOptions,
): Promise<HttpProxyHandle> {
  const redactKeys = options.redactKeys ?? [];
  const strict = options.strict ?? false;
  const redactor = createRedactor(redactKeys);
  const interactions: CassetteInteraction[] = [];
  let saved = false;

  const persist = () => {
    if (saved) return;
    saved = true;
    const cassette: Cassette = {
      version: 1,
      meta: {
        recordedAt: new Date().toISOString(),
        command: `http-proxy -> ${options.targetUrl}`,
        ...(redactKeys.length > 0 ? { redactKeys } : {}),
        ...(strict ? { strict: true } : {}),
      },
      interactions,
    };
    saveCassette(options.cassettePath, cassette);
  };

  const server = http.createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const target = buildTargetUrl(options.targetUrl, req.url);
        const body =
          req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH'
            ? await readBody(req)
            : undefined;

        const forwardHeaders: Record<string, string> = {};
        for (const headerName of [
          'content-type',
          'accept',
          'authorization',
          'mcp-session-id',
          'x-api-key',
        ]) {
          const val = req.headers[headerName];
          if (typeof val === 'string') {
            forwardHeaders[headerName] = val;
          }
        }

        const startedAt = Date.now();
        const upstream = await fetch(target, {
          method: req.method ?? 'POST',
          headers: forwardHeaders,
          ...(body !== undefined ? { body } : {}),
        });

        const contentType =
          upstream.headers.get('content-type') ?? 'application/json';
        const responseText = await upstream.text();
        const durationMs = Math.max(0, Date.now() - startedAt);

        if (body !== undefined && req.method === 'POST') {
          try {
            const reqMessages = parseJsonBodyMessages(body);
            const requests = reqMessages.filter(isJsonRpcRequest);
            const resMessages = contentType.includes('text/event-stream')
              ? parseSseJsonRpc(responseText)
              : parseJsonBodyMessages(responseText);
            const responses = resMessages.filter(isJsonRpcResponse);

            const byId = new Map<string, JsonRpcResponse>();
            for (const r of responses) {
              byId.set(`${typeof r.id}:${String(r.id)}`, r);
            }

            for (const rpcReq of requests) {
              if (strict && !RECORDABLE_SET.has(rpcReq.method)) {
                continue;
              }
              const matchedRes = byId.get(
                `${typeof rpcReq.id}:${String(rpcReq.id)}`,
              );
              if (matchedRes) {
                interactions.push({
                  method: rpcReq.method,
                  request: redactor.redact(rpcReq),
                  response: redactor.redact(matchedRes),
                  durationMs,
                });
              }
            }
          } catch {
            // Forward upstream body untouched even if parsing fails.
          }
        }

        const outHeaders: Record<string, string> = {
          'content-type': contentType,
        };
        const sessionHeader = upstream.headers.get('mcp-session-id');
        if (sessionHeader) {
          outHeaders['mcp-session-id'] = sessionHeader;
        }
        res.writeHead(upstream.status, outHeaders);
        res.end(responseText);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32000, message: `Upstream proxy error: ${msg}` },
          }),
        );
      }
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : (options.port ?? 0);

  let sigintHandler: (() => void) | undefined;
  let sigtermHandler: (() => void) | undefined;
  const close = async () => {
    if (sigintHandler) process.off('SIGINT', sigintHandler);
    if (sigtermHandler) process.off('SIGTERM', sigtermHandler);
    persist();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  if (options.registerSignalHandlers) {
    sigintHandler = () => {
      void close();
    };
    sigtermHandler = () => {
      void close();
    };
    process.once('SIGINT', sigintHandler);
    process.once('SIGTERM', sigtermHandler);
  }

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close,
    getRecordedCount: () => interactions.length,
  };
}

export interface HttpReplayHandle {
  port: number;
  url: string;
  close: () => Promise<ReplayResult>;
  getStats: () => ReplayResult;
}

/**
 * Starts an offline Streamable HTTP MCP mock server backed by a recorded cassette.
 */
export async function replayHttpSession(
  options: HttpReplayOptions,
): Promise<HttpReplayHandle> {
  const cassette =
    options.cassette ??
    (options.cassettePath ? loadCassette(options.cassettePath) : undefined);

  if (!cassette) {
    throw new Error('replayHttpSession requires either cassette or cassettePath');
  }

  const mode = options.mode ?? 'strict';
  const latencyMs = options.latencyMs ?? 0;
  const failOnMiss = options.failOnMiss ?? false;
  const forceSse = options.sse ?? false;

  const shouldRespondSse = (req: IncomingMessage): boolean => {
    if (forceSse) return true;
    const accept = String(req.headers['accept'] ?? '').toLowerCase();
    return accept.includes('text/event-stream') && !accept.includes('application/json');
  };

  const sendRpcPayload = (
    req: IncomingMessage,
    res: ServerResponse,
    payload: unknown,
  ) => {
    if (shouldRespondSse(req)) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      if (Array.isArray(payload)) {
        for (const item of payload) {
          res.write(`event: message\ndata: ${JSON.stringify(item)}\n\n`);
        }
      } else {
        res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
      }
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  const matcher = new CassetteMatcher(cassette.interactions, mode);
  const chaos = new ChaosEngine(options.chaos);

  let totalRequests = 0;
  let matchedRequests = 0;
  let missedRequests = 0;

  const handleRpcRequest = async (
    req: JsonRpcRequest,
  ): Promise<JsonRpcResponse> => {
    totalRequests++;
    const chaosOutcome = chaos.evaluate(req);
    const totalDelay = latencyMs + chaosOutcome.delayMs;
    if (totalDelay > 0) {
      await delay(totalDelay);
    }
    if (chaosOutcome.injectedError) {
      return chaosOutcome.injectedError;
    }

    const match = matcher.match(req);
    if (match.matched) {
      matchedRequests++;
      const cloned = structuredClone(match.interaction.response);
      cloned.id = req.id;
      return cloned;
    }

    missedRequests++;
    const code = match.methodExists ? -32602 : -32601;
    const canonicalParams = JSON.stringify(canonicalize(req.params ?? {}));
    const message = match.methodExists
      ? `No matching cassette entry for method "${req.method}" with params ${canonicalParams} (mode=${mode})`
      : `Method "${req.method}" was not recorded in cassette (mode=${mode})`;

    const miss: JsonRpcErrorResponse = {
      jsonrpc: '2.0',
      id: req.id,
      error: {
        code,
        message,
        data: { method: req.method, params: req.params ?? {}, mode },
      },
    };
    return miss;
  };

  const server = http.createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', mode }));
        return;
      }

      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }

      try {
        const raw = await readBody(req);
        const parsed: unknown = JSON.parse(raw);

        if (Array.isArray(parsed)) {
          const responses: JsonRpcResponse[] = [];
          for (const item of parsed) {
            if (typeof item !== 'object' || item === null) continue;
            const msg = item as JsonRpcMessage;
            if (isJsonRpcNotification(msg)) continue;
            if (isJsonRpcRequest(msg)) {
              responses.push(await handleRpcRequest(msg));
            }
          }
          if (responses.length === 0) {
            res.writeHead(202);
            res.end();
            return;
          }
          sendRpcPayload(req, res, responses);
          return;
        }

        if (typeof parsed !== 'object' || parsed === null) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Invalid Request' },
            }),
          );
          return;
        }

        const msg = parsed as JsonRpcMessage;
        if (isJsonRpcNotification(msg)) {
          res.writeHead(202);
          res.end();
          return;
        }

        if (!isJsonRpcRequest(msg)) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Invalid Request' },
            }),
          );
          return;
        }

        const response = await handleRpcRequest(msg);
        sendRpcPayload(req, res, response);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: `Parse error: ${msg}` },
          }),
        );
      }
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : (options.port ?? 0);

  const getStats = (): ReplayResult => ({
    totalRequests,
    matchedRequests,
    missedRequests,
    exitCode: failOnMiss && missedRequests > 0 ? 1 : 0,
  });

  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return getStats();
  };

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close,
    getStats,
  };
}

/**
 * Sequential Streamable HTTP / SSE client used by `verifySession --target <url>`.
 */
export class HttpMcpClient {
  private readonly targetUrl: string;
  private sessionId?: string;

  constructor(targetUrl: string) {
    this.targetUrl = targetUrl;
  }

  async sendRequest(
    request: JsonRpcRequest,
    timeoutMs: number,
  ): Promise<JsonRpcResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      };
      if (this.sessionId) {
        headers['mcp-session-id'] = this.sessionId;
      }

      const res = await fetch(this.targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(request),
        signal: controller.signal,
      });

      const returnedSession = res.headers.get('mcp-session-id');
      if (returnedSession) {
        this.sessionId = returnedSession;
      }

      const text = await res.text();
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${this.targetUrl}: ${text}`);
      }

      const contentType = res.headers.get('content-type') ?? '';
      const messages = contentType.includes('text/event-stream')
        ? parseSseJsonRpc(text)
        : parseJsonBodyMessages(text);

      const matched = messages.find(
        (m): m is JsonRpcResponse =>
          isJsonRpcResponse(m) && m.id === request.id,
      );
      const firstResponse = matched ?? messages.find(isJsonRpcResponse);

      if (!firstResponse) {
        throw new Error(
          `No JSON-RPC response found in HTTP payload from ${this.targetUrl}`,
        );
      }

      return firstResponse;
    } finally {
      clearTimeout(timer);
    }
  }

  async sendNotification(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<void> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (this.sessionId) {
      headers['mcp-session-id'] = this.sessionId;
    }
    try {
      await fetch(this.targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          method,
          ...(params ? { params } : {}),
        }),
      });
    } catch {
      // Notifications are best-effort.
    }
  }
}
