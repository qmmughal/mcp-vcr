#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Command } from 'commander';
import pc from 'picocolors';
import { parseRedactKeys } from './redactor.js';
import { recordSession } from './recorder.js';
import { replaySession } from './replayer.js';
import type { MatchMode } from './types.js';
import { verifySession } from './verifier.js';

function parseCommaList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function buildCli(): Command {
  const program = new Command();

  program
    .name('mcp-vcr')
    .description(
      'Zero-config CLI record-and-replay proxy and CI drift testing harness for MCP servers',
    )
    .version('0.1.0')
    .enablePositionalOptions();

  program
    .command('record')
    .description('Proxy stdio traffic to an MCP server and record a cassette')
    .requiredOption('--cassette <path>', 'Output cassette file path (.yaml or .json)')
    .option(
      '--redact <keys>',
      'Comma-separated additional field names to redact as <REDACTED>',
    )
    .option(
      '--strict',
      'Only record standard MCP methods and exit non-zero on malformed frames or unanswered requests',
      false,
    )
    .passThroughOptions()
    .argument('<command...>', 'Target MCP server command and arguments')
    .action(
      async (
        commandParts: string[],
        opts: { cassette: string; redact?: string; strict?: boolean },
      ) => {
        const [command, ...args] = commandParts;
        if (!command) {
          throw new Error('Missing target MCP server command');
        }
        const result = await recordSession({
          cassettePath: opts.cassette,
          command,
          args,
          redactKeys: parseRedactKeys(opts.redact),
          strict: Boolean(opts.strict),
        });
        process.exitCode = result.exitCode;
      },
    );

  program
    .command('replay')
    .description(
      'Replay recorded MCP responses over stdio without spawning the real server',
    )
    .requiredOption('--cassette <path>', 'Input cassette file path (.yaml or .json)')
    .option(
      '--mode <mode>',
      'Request matching mode: strict (canonical params) or fuzzy (method + tool/resource name)',
      'strict',
    )
    .option(
      '--latency <ms>',
      'Simulated response delay in milliseconds',
      '0',
    )
    .option(
      '--fail-on-miss',
      'Exit with non-zero code if any incoming request misses the cassette',
      false,
    )
    .action(
      async (opts: {
        cassette: string;
        mode: string;
        latency: string;
        failOnMiss?: boolean;
      }) => {
        if (opts.mode !== 'strict' && opts.mode !== 'fuzzy') {
          throw new Error(
            `Invalid --mode "${opts.mode}". Expected "strict" or "fuzzy".`,
          );
        }
        const latencyMs = Number(opts.latency);
        if (!Number.isFinite(latencyMs) || latencyMs < 0) {
          throw new Error(
            `Invalid --latency "${opts.latency}". Expected a non-negative number.`,
          );
        }
        const result = await replaySession({
          cassettePath: opts.cassette,
          mode: opts.mode as MatchMode,
          latencyMs,
          failOnMiss: Boolean(opts.failOnMiss),
        });
        process.exitCode = result.exitCode;
      },
    );

  program
    .command('verify')
    .description(
      'Replay recorded cassette requests against a live MCP server and detect response drift',
    )
    .requiredOption('--cassette <path>', 'Cassette file path (.yaml or .json)')
    .option(
      '--ignore-fields <fields>',
      'Comma-separated field names or dot-paths to ignore during diffing',
    )
    .option(
      '--timeout <ms>',
      'Per-request timeout in milliseconds',
      '10000',
    )
    .passThroughOptions()
    .argument('<command...>', 'Target MCP server command and arguments')
    .action(
      async (
        commandParts: string[],
        opts: { cassette: string; ignoreFields?: string; timeout: string },
      ) => {
        const [command, ...args] = commandParts;
        if (!command) {
          throw new Error('Missing target MCP server command');
        }
        const timeoutMs = Number(opts.timeout);
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
          throw new Error(
            `Invalid --timeout "${opts.timeout}". Expected a positive number.`,
          );
        }
        const result = await verifySession({
          cassettePath: opts.cassette,
          command,
          args,
          ignoreFields: parseCommaList(opts.ignoreFields),
          timeoutMs,
        });
        process.exitCode = result.exitCode;
      },
    );

  return program;
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const resolved = fs.realpathSync(entry);
    return pathToFileURL(resolved).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  buildCli()
    .parseAsync(process.argv)
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${pc.red(`mcp-vcr error:`)} ${msg}\n`);
      process.exitCode = 1;
    });
}
