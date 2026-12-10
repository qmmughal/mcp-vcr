import { describe, expect, it } from 'vitest';
import {
  CassetteMatcher,
  canonicalStringify,
  canonicalize,
} from '../src/matcher.js';
import type { CassetteInteraction } from '../src/types.js';

const sampleInteractions: CassetteInteraction[] = [
  {
    method: 'tools/call',
    request: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'get_weather',
        arguments: {
          city: 'Tokyo',
          units: 'celsius',
        },
      },
    },
    response: {
      jsonrpc: '2.0',
      id: 1,
      result: { text: 'Tokyo: 22C' },
    },
  },
  {
    method: 'tools/call',
    request: {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'get_weather',
        arguments: {
          city: 'Tokyo',
          units: 'celsius',
        },
      },
    },
    response: {
      jsonrpc: '2.0',
      id: 2,
      result: { text: 'Tokyo: 23C' },
    },
  },
  {
    method: 'resources/read',
    request: {
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: {
        uri: 'demo://docs/readme',
      },
    },
    response: {
      jsonrpc: '2.0',
      id: 3,
      result: { contents: [{ uri: 'demo://docs/readme', text: 'hi' }] },
    },
  },
];

describe('canonicalize & CassetteMatcher', () => {
  it('canonicalizes nested objects regardless of key insertion order while preserving array order', () => {
    const a = { z: 1, a: { d: 4, b: [3, 2, { y: 1, x: 0 }] } };
    const b = { a: { b: [3, 2, { x: 0, y: 1 }], d: 4 }, z: 1 };

    expect(canonicalStringify(a)).toBe(canonicalStringify(b));
    expect(canonicalize([3, 2, 1])).toEqual([3, 2, 1]);
  });

  it('matches in strict mode with reordered keys and replays duplicate calls in sequence', () => {
    const matcher = new CassetteMatcher(sampleInteractions, 'strict');

    const req1 = {
      jsonrpc: '2.0' as const,
      id: 10,
      method: 'tools/call',
      params: {
        arguments: { units: 'celsius', city: 'Tokyo' },
        name: 'get_weather',
      },
    };

    const first = matcher.match(req1);
    const second = matcher.match(req1);
    const third = matcher.match(req1);

    expect(first.matched).toBe(true);
    expect(first.matched && first.interaction.response).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { text: 'Tokyo: 22C' },
    });

    expect(second.matched).toBe(true);
    expect(second.matched && second.interaction.response).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: { text: 'Tokyo: 23C' },
    });

    // Exhausted duplicate falls back to last matching entry.
    expect(third.matched).toBe(true);
    expect(third.matched && third.interaction.response).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: { text: 'Tokyo: 23C' },
    });
  });

  it('reports methodExists accurately on strict misses', () => {
    const matcher = new CassetteMatcher(sampleInteractions, 'strict');

    const paramMiss = matcher.match({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'get_weather', arguments: { city: 'Paris' } },
    });
    expect(paramMiss).toEqual({ matched: false, methodExists: true });

    const methodMiss = matcher.match({
      jsonrpc: '2.0',
      id: 12,
      method: 'prompts/get',
      params: { name: 'unknown' },
    });
    expect(methodMiss).toEqual({ matched: false, methodExists: false });
  });

  it('matches dynamic arguments in fuzzy mode using method + tool name or resource uri', () => {
    const matcher = new CassetteMatcher(sampleInteractions, 'fuzzy');

    const fuzzyTool = matcher.match({
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'get_weather',
        arguments: { city: 'Osaka', requestTimestamp: '2026-12-11T00:00:00Z' },
      },
    });
    expect(fuzzyTool.matched).toBe(true);
    expect(fuzzyTool.matched && fuzzyTool.matchType).toBe('fuzzy');

    const fuzzyResource = matcher.match({
      jsonrpc: '2.0',
      id: 21,
      method: 'resources/read',
      params: { uri: 'demo://docs/readme', traceId: 'uuid-123' },
    });
    expect(fuzzyResource.matched).toBe(true);

    const wrongTool = matcher.match({
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: { name: 'non_existent_tool', arguments: {} },
    });
    expect(wrongTool).toEqual({ matched: false, methodExists: true });
  });
});
