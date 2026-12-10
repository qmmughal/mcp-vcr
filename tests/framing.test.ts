import { describe, expect, it } from 'vitest';
import {
  LineBufferedJsonRpcParser,
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcResponse,
  serializeJsonRpc,
} from '../src/framing.js';

describe('LineBufferedJsonRpcParser', () => {
  it('handles messages split across multiple partial chunks', () => {
    const parser = new LineBufferedJsonRpcParser();
    const part1 = Buffer.from('{"jsonrpc":"2.0","id":1,');
    const part2 = Buffer.from('"method":"tools/list","params":{}');
    const part3 = Buffer.from('}\n');

    expect(parser.push(part1)).toEqual([]);
    expect(parser.push(part2)).toEqual([]);
    const parsed = parser.push(part3);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.message).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
  });

  it('handles multiple messages in one chunk and ignores empty lines', () => {
    const parser = new LineBufferedJsonRpcParser();
    const chunk =
      '\n  \r\n{"jsonrpc":"2.0","id":1,"method":"initialize"}\r\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n\n';

    const parsed = parser.push(chunk);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.message && isJsonRpcRequest(parsed[0].message)).toBe(
      true,
    );
    expect(
      parsed[1]?.message && isJsonRpcNotification(parsed[1].message),
    ).toBe(true);
  });

  it('handles multi-byte UTF-8 characters split across chunks', () => {
    const parser = new LineBufferedJsonRpcParser();
    const payload = Buffer.from(
      '{"jsonrpc":"2.0","id":"utf8","result":{"text":"こんにちは🚀"}}\n',
      'utf8',
    );
    const splitAt = payload.indexOf('🚀') + 2;
    const firstHalf = payload.subarray(0, splitAt);
    const secondHalf = payload.subarray(splitAt);

    expect(parser.push(firstHalf)).toEqual([]);
    const parsed = parser.push(secondHalf);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.message && isJsonRpcResponse(parsed[0].message)).toBe(
      true,
    );
    expect(parsed[0]?.message).toEqual({
      jsonrpc: '2.0',
      id: 'utf8',
      result: { text: 'こんにちは🚀' },
    });
  });

  it('flushes trailing line without newline and surfaces parse errors without dropping subsequent lines', () => {
    const parser = new LineBufferedJsonRpcParser();
    const mixed = parser.push('{bad json\n{"jsonrpc":"2.0","id":2,"result":{}}');
    expect(mixed).toHaveLength(1);
    expect(mixed[0]?.error).toBeInstanceOf(Error);

    const flushed = parser.flush();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.message).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: {},
    });
  });

  it('serializes JSON-RPC messages with trailing newline', () => {
    const serialized = serializeJsonRpc({
      jsonrpc: '2.0',
      id: 7,
      result: { ok: true },
    });
    expect(serialized).toBe('{"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n');
  });
});
