import type {
  CassetteInteraction,
  JsonRpcRequest,
  MatchMode,
} from './types.js';

/**
 * Recursively sorts object keys lexicographically while preserving array element order.
 */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (typeof value === 'object' && value !== null) {
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value ?? {}));
}

function getFuzzyKey(
  method: string,
  params: JsonRpcRequest['params'],
): string | null {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return method;
  }
  if (method === 'tools/call' || method === 'prompts/get') {
    const name = params['name'];
    return typeof name === 'string' ? `${method}:name:${name}` : null;
  }
  if (method === 'resources/read') {
    const uri = params['uri'];
    return typeof uri === 'string' ? `${method}:uri:${uri}` : null;
  }
  return method;
}

export type MatchResult =
  | {
      matched: true;
      interaction: CassetteInteraction;
      matchType: 'strict' | 'fuzzy';
      index: number;
    }
  | {
      matched: false;
      methodExists: boolean;
    };

/**
 * Matches incoming JSON-RPC requests against recorded cassette interactions.
 * Sequential duplicate calls consume matching interactions in order, then stay on the
 * last matching interaction once exhausted so idempotent calls keep succeeding.
 */
export class CassetteMatcher {
  private readonly interactions: CassetteInteraction[];
  private readonly mode: MatchMode;
  private readonly usageCounts: number[];
  private readonly recordedMethods: Set<string>;

  constructor(interactions: CassetteInteraction[], mode: MatchMode = 'strict') {
    this.interactions = interactions;
    this.mode = mode;
    this.usageCounts = new Array(interactions.length).fill(0);
    this.recordedMethods = new Set(interactions.map((item) => item.method));
  }

  match(request: JsonRpcRequest): MatchResult {
    const strictCandidates = this.findStrictMatches(request);
    if (strictCandidates.length > 0) {
      const index = this.pickCandidate(strictCandidates);
      const interaction = this.interactions[index];
      if (interaction) {
        return {
          matched: true,
          interaction,
          matchType: 'strict',
          index,
        };
      }
    }

    if (this.mode === 'fuzzy') {
      const fuzzyCandidates = this.findFuzzyMatches(request);
      if (fuzzyCandidates.length > 0) {
        const index = this.pickCandidate(fuzzyCandidates);
        const interaction = this.interactions[index];
        if (interaction) {
          return {
            matched: true,
            interaction,
            matchType: 'fuzzy',
            index,
          };
        }
      }
    }

    return {
      matched: false,
      methodExists: this.recordedMethods.has(request.method),
    };
  }

  private findStrictMatches(request: JsonRpcRequest): number[] {
    const incomingKey = canonicalStringify(request.params ?? {});
    const matches: number[] = [];

    for (let i = 0; i < this.interactions.length; i++) {
      const item = this.interactions[i];
      if (!item || item.method !== request.method) {
        continue;
      }
      const recordedKey = canonicalStringify(item.request.params ?? {});
      if (recordedKey === incomingKey) {
        matches.push(i);
      }
    }

    return matches;
  }

  private findFuzzyMatches(request: JsonRpcRequest): number[] {
    const incomingKey = getFuzzyKey(request.method, request.params);
    if (!incomingKey) {
      return [];
    }

    const matches: number[] = [];
    for (let i = 0; i < this.interactions.length; i++) {
      const item = this.interactions[i];
      if (!item || item.method !== request.method) {
        continue;
      }
      const recordedKey = getFuzzyKey(item.method, item.request.params);
      if (recordedKey === incomingKey) {
        matches.push(i);
      }
    }

    return matches;
  }

  private pickCandidate(indices: number[]): number {
    for (const index of indices) {
      if ((this.usageCounts[index] ?? 0) === 0) {
        this.usageCounts[index] = 1;
        return index;
      }
    }
    const lastIndex = indices[indices.length - 1] ?? 0;
    this.usageCounts[lastIndex] = (this.usageCounts[lastIndex] ?? 0) + 1;
    return lastIndex;
  }
}
