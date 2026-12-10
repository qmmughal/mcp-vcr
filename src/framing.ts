import { StringDecoder } from 'node:string_decoder';
import type {
  JsonRpcMessage,
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
} from './types.js';

export interface ParsedLine {
  raw: string;
  message?: JsonRpcMessage;
  error?: Error;
}

/**
 * Stateful newline-delimited JSON-RPC 2.0 stream parser.
 * Handles arbitrary chunk boundaries, multi-byte UTF-8 splits, CRLF/LF line endings,
 * and multiple messages inside a single chunk without dropping lines.
 */
export class LineBufferedJsonRpcParser {
  private readonly decoder = new StringDecoder('utf8');
  private buffer = '';

  push(chunk: Buffer | string): ParsedLine[] {
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    if (!text) {
      return [];
    }
    this.buffer += text;
    return this.drainLines(false);
  }

  flush(): ParsedLine[] {
    const trailing = this.decoder.end();
    if (trailing) {
      this.buffer += trailing;
    }
    return this.drainLines(true);
  }

  private drainLines(includeRemainder: boolean): ParsedLine[] {
    const results: ParsedLine[] = [];
    let newlineIndex = this.buffer.indexOf('\n');

    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newlineIndex + 1);
      const parsed = this.parseLine(line);
      if (parsed) {
        results.push(parsed);
      }
      newlineIndex = this.buffer.indexOf('\n');
    }

    if (includeRemainder && this.buffer.length > 0) {
      const line = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      const parsed = this.parseLine(line);
      if (parsed) {
        results.push(parsed);
      }
    }

    return results;
  }

  private parseLine(raw: string): ParsedLine | null {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return null;
    }

    try {
      const value: unknown = JSON.parse(trimmed);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return {
          raw,
          error: new Error('Invalid JSON-RPC message: expected a JSON object'),
        };
      }
      return { raw, message: value as JsonRpcMessage };
    } catch (err) {
      return {
        raw,
        error: err instanceof Error ? err : new Error(String(err)),
      };
    }
  }
}

export function isJsonRpcRequest(msg: JsonRpcMessage): msg is JsonRpcRequest {
  return (
    'method' in msg &&
    typeof msg.method === 'string' &&
    'id' in msg &&
    msg.id !== undefined
  );
}

export function isJsonRpcNotification(
  msg: JsonRpcMessage,
): msg is JsonRpcNotification {
  return (
    'method' in msg &&
    typeof msg.method === 'string' &&
    (!('id' in msg) || msg.id === undefined)
  );
}

export function isJsonRpcResponse(msg: JsonRpcMessage): msg is JsonRpcResponse {
  return (
    !('method' in msg) &&
    'id' in msg &&
    ('result' in msg || 'error' in msg)
  );
}

export function serializeJsonRpc(msg: JsonRpcMessage): string {
  return `${JSON.stringify(msg)}\n`;
}

export function serializeIdKey(id: string | number | null): string {
  return `${typeof id}:${String(id)}`;
}
