import { loadCassette } from './cassette.js';
import { ChaosEngine } from './chaos.js';
import {
  LineBufferedJsonRpcParser,
  isJsonRpcNotification,
  isJsonRpcRequest,
  serializeJsonRpc,
} from './framing.js';
import { CassetteMatcher, canonicalize } from './matcher.js';
import type {
  JsonRpcErrorResponse,
  JsonRpcResponse,
  ReplayOptions,
  ReplayResult,
} from './types.js';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

export async function replaySession(
  options: ReplayOptions,
): Promise<ReplayResult> {
  const cassette =
    options.cassette ??
    (options.cassettePath ? loadCassette(options.cassettePath) : undefined);

  if (!cassette) {
    throw new Error('replaySession requires either cassette or cassettePath');
  }

  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const mode = options.mode ?? 'strict';
  const latencyMs = options.latencyMs ?? 0;
  const failOnMiss = options.failOnMiss ?? false;

  const matcher = new CassetteMatcher(cassette.interactions, mode);
  const chaos = new ChaosEngine(options.chaos);
  const parser = new LineBufferedJsonRpcParser();

  let totalRequests = 0;
  let matchedRequests = 0;
  let missedRequests = 0;

  let writeChain = Promise.resolve();
  const inFlight: Set<Promise<void>> = new Set();

  const scheduleWrite = (response: JsonRpcResponse, extraDelayMs = 0) => {
    const totalDelay = latencyMs + extraDelayMs;
    const task = (async () => {
      if (totalDelay > 0) {
        await delay(totalDelay);
      }
      writeChain = writeChain.then(() => {
        output.write(serializeJsonRpc(response));
      });
      await writeChain;
    })();
    inFlight.add(task);
    void task.finally(() => {
      inFlight.delete(task);
    });
  };

  const processLines = (
    parsedLines: ReturnType<LineBufferedJsonRpcParser['push']>,
  ) => {
    for (const item of parsedLines) {
      if (item.error) {
        const errorResp: JsonRpcErrorResponse = {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: `Parse error: ${item.error.message}`,
          },
        };
        scheduleWrite(errorResp);
        continue;
      }

      if (!item.message) {
        continue;
      }

      if (isJsonRpcNotification(item.message)) {
        // Notifications have no id and never receive a JSON-RPC response.
        continue;
      }

      if (!isJsonRpcRequest(item.message)) {
        continue;
      }

      totalRequests++;
      const req = item.message;
      const chaosOutcome = chaos.evaluate(req);
      if (chaosOutcome.injectedError) {
        scheduleWrite(chaosOutcome.injectedError, chaosOutcome.delayMs);
        continue;
      }

      const result = matcher.match(req);

      if (result.matched) {
        matchedRequests++;
        const cloned = deepClone(result.interaction.response);
        cloned.id = req.id;
        scheduleWrite(cloned, chaosOutcome.delayMs);
      } else {
        missedRequests++;
        const code = result.methodExists ? -32602 : -32601;
        const canonicalParams = JSON.stringify(canonicalize(req.params ?? {}));
        const reason = result.methodExists
          ? `No matching cassette entry for method "${req.method}" with params ${canonicalParams} (mode=${mode})`
          : `Method "${req.method}" was not recorded in cassette (mode=${mode})`;

        const missResponse: JsonRpcErrorResponse = {
          jsonrpc: '2.0',
          id: req.id,
          error: {
            code,
            message: reason,
            data: {
              method: req.method,
              params: req.params ?? {},
              mode,
            },
          },
        };
        scheduleWrite(missResponse, chaosOutcome.delayMs);
      }
    }
  };

  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer | string) => {
      processLines(parser.push(chunk));
    };

    const onEnd = () => {
      processLines(parser.flush());
      cleanup();
      resolve();
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('close', onEnd);
      input.off('error', onError);
    };

    input.on('data', onData);
    input.once('end', onEnd);
    input.once('close', onEnd);
    input.once('error', onError);
  });

  while (inFlight.size > 0) {
    await Promise.all(Array.from(inFlight));
  }
  await writeChain;

  const exitCode: 0 | 1 = failOnMiss && missedRequests > 0 ? 1 : 0;

  return {
    totalRequests,
    matchedRequests,
    missedRequests,
    exitCode,
  };
}
