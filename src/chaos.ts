import type {
  ChaosErrorRule,
  ChaosOptions,
  ChaosTimeoutRule,
  JsonRpcErrorResponse,
  JsonRpcRequest,
} from './types.js';

export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Parses CLI rules of the form `<toolOrMethod|*>:<code>:<message>`
 * (e.g. `get_weather:-32029:Rate limit exceeded`).
 */
export function parseInjectErrorRules(rawRules: string[] = []): ChaosErrorRule[] {
  return rawRules.map((raw) => {
    const firstColon = raw.indexOf(':');
    const secondColon = firstColon === -1 ? -1 : raw.indexOf(':', firstColon + 1);
    if (firstColon <= 0 || secondColon <= firstColon + 1) {
      throw new Error(
        `Invalid --inject-error rule "${raw}". Expected "<toolOrMethod|*>:<code>:<message>".`,
      );
    }
    const target = raw.slice(0, firstColon).trim();
    const codeStr = raw.slice(firstColon + 1, secondColon).trim();
    const message = raw.slice(secondColon + 1).trim();
    const code = Number(codeStr);
    if (!Number.isInteger(code)) {
      throw new Error(
        `Invalid JSON-RPC error code "${codeStr}" in --inject-error rule "${raw}".`,
      );
    }
    if (!message) {
      throw new Error(
        `Missing error message in --inject-error rule "${raw}".`,
      );
    }
    return { target, code, message };
  });
}

/**
 * Parses CLI rules of the form `<toolOrMethod|*>:<delayMs>`
 * (e.g. `get_weather:250`).
 */
export function parseTimeoutToolRules(
  rawRules: string[] = [],
): ChaosTimeoutRule[] {
  return rawRules.map((raw) => {
    const colon = raw.lastIndexOf(':');
    if (colon <= 0) {
      throw new Error(
        `Invalid --timeout-tool rule "${raw}". Expected "<toolOrMethod|*>:<ms>".`,
      );
    }
    const target = raw.slice(0, colon).trim();
    const delayStr = raw.slice(colon + 1).trim();
    const delayMs = Number(delayStr);
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new Error(
        `Invalid delay "${delayStr}" in --timeout-tool rule "${raw}".`,
      );
    }
    return { target, delayMs };
  });
}

function getRequestTargets(request: JsonRpcRequest): string[] {
  const targets = [request.method, '*'];
  if (
    typeof request.params === 'object' &&
    request.params !== null &&
    !Array.isArray(request.params)
  ) {
    const name = request.params['name'];
    if (typeof name === 'string') {
      targets.unshift(name);
    }
    const uri = request.params['uri'];
    if (typeof uri === 'string') {
      targets.unshift(uri);
    }
  }
  return targets;
}

export interface ChaosEvaluation {
  delayMs: number;
  injectedError?: JsonRpcErrorResponse;
}

export class ChaosEngine {
  private readonly failRate: number;
  private readonly jitterMs: number;
  private readonly injectErrors: ChaosErrorRule[];
  private readonly timeoutTools: ChaosTimeoutRule[];
  private readonly rand: () => number;

  constructor(options: ChaosOptions = {}) {
    const failRate = options.failRate ?? 0;
    if (!Number.isFinite(failRate) || failRate < 0 || failRate > 1) {
      throw new Error(
        `Invalid --fail-rate "${failRate}". Expected a number between 0 and 1.`,
      );
    }
    const jitterMs = options.jitterMs ?? 0;
    if (!Number.isFinite(jitterMs) || jitterMs < 0) {
      throw new Error(
        `Invalid --jitter "${jitterMs}". Expected a non-negative number.`,
      );
    }
    this.failRate = failRate;
    this.jitterMs = jitterMs;
    this.injectErrors = options.injectErrors ?? [];
    this.timeoutTools = options.timeoutTools ?? [];
    this.rand =
      options.seed !== undefined
        ? createSeededRandom(options.seed)
        : Math.random;
  }

  evaluate(request: JsonRpcRequest): ChaosEvaluation {
    const targets = new Set(getRequestTargets(request));

    let delayMs = 0;
    for (const rule of this.timeoutTools) {
      if (targets.has(rule.target)) {
        delayMs = Math.max(delayMs, rule.delayMs);
      }
    }
    if (this.jitterMs > 0) {
      delayMs += Math.floor(this.rand() * (this.jitterMs + 1));
    }

    for (const rule of this.injectErrors) {
      if (targets.has(rule.target)) {
        return {
          delayMs,
          injectedError: {
            jsonrpc: '2.0',
            id: request.id,
            error: {
              code: rule.code,
              message: rule.message,
              data: {
                chaos: true,
                ruleTarget: rule.target,
                method: request.method,
              },
            },
          },
        };
      }
    }

    if (this.failRate > 0 && this.rand() < this.failRate) {
      return {
        delayMs,
        injectedError: {
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: -32000,
            message: `Chaos injected failure for "${request.method}" (failRate=${this.failRate})`,
            data: {
              chaos: true,
              failRate: this.failRate,
              method: request.method,
            },
          },
        },
      };
    }

    return { delayMs };
  }
}
