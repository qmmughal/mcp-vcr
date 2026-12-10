import { saveCassette } from './cassette.js';
import {
  LineBufferedJsonRpcParser,
  isJsonRpcRequest,
  isJsonRpcResponse,
  serializeIdKey,
} from './framing.js';
import { createRedactor } from './redactor.js';
import { spawnMcpServer } from './spawn.js';
import {
  RECORDABLE_MCP_METHODS,
  type Cassette,
  type CassetteInteraction,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type RecordOptions,
  type RecordResult,
} from './types.js';

const RECORDABLE_SET = new Set<string>(RECORDABLE_MCP_METHODS);

interface PendingInteraction {
  orderIndex: number;
  startedAt: number;
  request: JsonRpcRequest;
  response?: JsonRpcResponse;
  durationMs?: number;
}

export async function recordSession(
  options: RecordOptions,
): Promise<RecordResult> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const args = options.args ?? [];
  const strict = options.strict ?? false;
  const redactKeys = options.redactKeys ?? [];
  const registerSignals = options.registerSignalHandlers ?? true;
  const redactor = createRedactor(redactKeys);

  const child = spawnMcpServer(options.command, args);
  const clientParser = new LineBufferedJsonRpcParser();
  const serverParser = new LineBufferedJsonRpcParser();

  const orderedEntries: PendingInteraction[] = [];
  const pendingById = new Map<string, PendingInteraction>();
  let strictFailures = 0;
  let saved = false;

  const persistCassette = () => {
    if (saved) return;
    saved = true;

    const interactions: CassetteInteraction[] = [];
    for (const entry of orderedEntries) {
      if (!entry.response) {
        if (strict) {
          strictFailures++;
        }
        continue;
      }
      interactions.push({
        method: entry.request.method,
        request: redactor.redact(entry.request),
        response: redactor.redact(entry.response),
        ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
      });
    }

    const commandLine = [options.command, ...args].join(' ');
    const cassette: Cassette = {
      version: 1,
      meta: {
        recordedAt: new Date().toISOString(),
        command: commandLine,
        ...(redactKeys.length > 0 ? { redactKeys } : {}),
        ...(strict ? { strict: true } : {}),
      },
      interactions,
    };

    saveCassette(options.cassettePath, cassette);
  };

  const handleClientParsed = (
    parsedList: ReturnType<LineBufferedJsonRpcParser['push']>,
  ) => {
    for (const item of parsedList) {
      // Forward raw line verbatim to the target MCP server.
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.write(`${item.raw}\n`);
      }

      if (item.error) {
        if (strict) {
          strictFailures++;
        }
        continue;
      }

      if (item.message && isJsonRpcRequest(item.message)) {
        const shouldRecord = !strict || RECORDABLE_SET.has(item.message.method);
        if (shouldRecord) {
          const entry: PendingInteraction = {
            orderIndex: orderedEntries.length,
            startedAt: Date.now(),
            request: item.message,
          };
          orderedEntries.push(entry);
          pendingById.set(serializeIdKey(item.message.id), entry);
        }
      }
    }
  };

  const handleServerParsed = (
    parsedList: ReturnType<LineBufferedJsonRpcParser['push']>,
  ) => {
    for (const item of parsedList) {
      // Forward raw line verbatim to the client.
      output.write(`${item.raw}\n`);

      if (item.error) {
        if (strict) {
          strictFailures++;
        }
        continue;
      }

      if (item.message && isJsonRpcResponse(item.message)) {
        const key = serializeIdKey(item.message.id);
        const pending = pendingById.get(key);
        if (pending) {
          pending.response = item.message;
          pending.durationMs = Math.max(0, Date.now() - pending.startedAt);
          pendingById.delete(key);
        }
      }
    }
  };

  const onInputData = (chunk: Buffer | string) => {
    handleClientParsed(clientParser.push(chunk));
  };

  const onInputEnd = () => {
    handleClientParsed(clientParser.flush());
    if (!child.stdin.destroyed && !child.stdin.writableEnded) {
      child.stdin.end();
    }
  };

  const onServerData = (chunk: Buffer | string) => {
    handleServerParsed(serverParser.push(chunk));
  };

  const onServerEnd = () => {
    handleServerParsed(serverParser.flush());
  };

  input.on('data', onInputData);
  input.once('end', onInputEnd);
  child.stdout.on('data', onServerData);
  child.stdout.once('end', onServerEnd);

  let sigintHandler: (() => void) | undefined;
  let sigtermHandler: (() => void) | undefined;

  if (registerSignals) {
    sigintHandler = () => {
      persistCassette();
      if (child.exitCode === null) {
        child.kill('SIGINT');
      }
    };
    sigtermHandler = () => {
      persistCassette();
      if (child.exitCode === null) {
        child.kill('SIGTERM');
      }
    };
    process.once('SIGINT', sigintHandler);
    process.once('SIGTERM', sigtermHandler);
  }

  try {
    const childExitCode = await new Promise<number>((resolve, reject) => {
      let childExited = false;
      let stdoutEnded = false;
      let exitCode = 0;

      const maybeFinish = () => {
        if (childExited && stdoutEnded) {
          resolve(exitCode);
        }
      };

      child.once('error', (err) => {
        reject(err);
      });

      child.stdout.once('end', () => {
        stdoutEnded = true;
        maybeFinish();
      });

      child.once('exit', (code, signal) => {
        childExited = true;
        exitCode = code ?? (signal ? 1 : 0);
        maybeFinish();
      });
    });

    persistCassette();

    const recordedCount = orderedEntries.filter(
      (entry) => entry.response !== undefined,
    ).length;

    const finalExitCode =
      childExitCode !== 0 ? childExitCode : strict && strictFailures > 0 ? 1 : 0;

    return {
      cassettePath: options.cassettePath,
      recordedCount,
      exitCode: finalExitCode,
    };
  } finally {
    input.off('data', onInputData);
    input.off('end', onInputEnd);
    child.stdout.off('data', onServerData);
    child.stdout.off('end', onServerEnd);
    if (sigintHandler) {
      process.off('SIGINT', sigintHandler);
    }
    if (sigtermHandler) {
      process.off('SIGTERM', sigtermHandler);
    }
    persistCassette();
  }
}
