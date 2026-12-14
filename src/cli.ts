#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Command } from 'commander';
import pc from 'picocolors';
import { loadCassette } from './cassette.js';
import {
  parseInjectErrorRules,
  parseTimeoutToolRules,
} from './chaos.js';
import {
  recordHttpSession,
  replayHttpSession,
} from './http-transport.js';
import {
  auditCassette,
  fixCassetteSecrets,
  formatAuditReport,
  formatInspectReport,
  inspectCassette,
} from './inspector.js';
import { parseRedactKeys } from './redactor.js';
import { recordSession } from './recorder.js';
import { replaySession } from './replayer.js';
import {
  formatSchemaReport,
  validateCassetteSchema,
} from './schema-validator.js';
import type { MatchMode, ReportFormat } from './types.js';
import { startUiServer } from './ui-server.js';
import { diffCassettes, verifySession } from './verifier.js';
import {
  listClientConfigServers,
  resolveClientConfigPath,
  unwrapClientConfig,
  wrapClientConfig,
  type ClientAppName,
} from './wrapper.js';

function parseCommaList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function collectRepeatable(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function isReportFormat(value: string): value is ReportFormat {
  return (
    value === 'text' ||
    value === 'markdown' ||
    value === 'junit' ||
    value === 'json' ||
    value === 'html'
  );
}

function resolveTargetConfigPath(opts: {
  config?: string;
  client?: string;
}): string {
  if (opts.config) return opts.config;
  if (opts.client) {
    if (
      opts.client !== 'claude' &&
      opts.client !== 'cursor' &&
      opts.client !== 'windsurf'
    ) {
      throw new Error(
        `Invalid --client "${opts.client}". Expected claude, cursor, or windsurf.`,
      );
    }
    return resolveClientConfigPath(opts.client as ClientAppName);
  }
  throw new Error('Provide either --config <path> or --client <claude|cursor|windsurf>.');
}

export function buildCli(): Command {
  const program = new Command();

  program
    .name('mcp-vcr')
    .description(
      'Zero-config CLI record-and-replay proxy, chaos tester, and CI drift harness for MCP servers',
    )
    .version('0.3.0')
    .enablePositionalOptions();

  program
    .command('record')
    .description(
      'Proxy stdio or Streamable HTTP/SSE traffic to an MCP server and record a cassette',
    )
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
    .option(
      '--target <url>',
      'Upstream Streamable HTTP / SSE MCP server URL (starts a local HTTP recording proxy)',
    )
    .option(
      '--port <port>',
      'Local port for HTTP recording proxy when --target is used (default: 0 ephemeral)',
      '0',
    )
    .passThroughOptions()
    .argument('[command...]', 'Target stdio MCP server command and arguments')
    .action(
      async (
        commandParts: string[],
        opts: {
          cassette: string;
          redact?: string;
          strict?: boolean;
          target?: string;
          port: string;
        },
      ) => {
        if (opts.target) {
          const port = Number(opts.port);
          if (!Number.isInteger(port) || port < 0) {
            throw new Error(`Invalid --port "${opts.port}".`);
          }
          const proxy = await recordHttpSession({
            cassettePath: opts.cassette,
            targetUrl: opts.target,
            port,
            redactKeys: parseRedactKeys(opts.redact),
            strict: Boolean(opts.strict),
            registerSignalHandlers: true,
          });
          process.stdout.write(
            `${pc.green('mcp-vcr HTTP record proxy listening')} at ${pc.cyan(proxy.url)} -> ${opts.target}\nPress Ctrl+C to save cassette and exit.\n`,
          );
          await new Promise<void>((resolve) => {
            const done = () => {
              void proxy.close().then(() => resolve());
            };
            process.once('SIGINT', done);
            process.once('SIGTERM', done);
          });
          return;
        }

        const [command, ...args] = commandParts;
        if (!command) {
          throw new Error(
            'Missing target MCP server command (or pass --target <url> for HTTP/SSE mode)',
          );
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
      'Replay recorded MCP responses over stdio or HTTP without spawning the real server',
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
    .option(
      '--port <port>',
      'Serve replay over Streamable HTTP on this local port instead of stdio',
    )
    .option(
      '--sse',
      'Respond with text/event-stream (SSE) payloads in HTTP replay mode',
      false,
    )
    .option(
      '--fail-rate <rate>',
      'Chaos mode: probability (0..1) of injecting a JSON-RPC error',
      '0',
    )
    .option(
      '--chaos-seed <seed>',
      'Deterministic PRNG seed for reproducible --fail-rate and --jitter chaos runs',
    )
    .option(
      '--jitter <ms>',
      'Chaos mode: add random 0..ms latency jitter per request',
      '0',
    )
    .option(
      '--inject-error <rule>',
      'Chaos mode: inject error for tool/method (<target|*>:<code>:<message>)',
      collectRepeatable,
      [],
    )
    .option(
      '--timeout-tool <rule>',
      'Chaos mode: add extra delay to tool/method (<target|*>:<ms>)',
      collectRepeatable,
      [],
    )
    .action(
      async (opts: {
        cassette: string;
        mode: string;
        latency: string;
        failOnMiss?: boolean;
        port?: string;
        sse?: boolean;
        failRate: string;
        chaosSeed?: string;
        jitter: string;
        injectError: string[];
        timeoutTool: string[];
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
        const failRate = Number(opts.failRate);
        if (!Number.isFinite(failRate) || failRate < 0 || failRate > 1) {
          throw new Error(
            `Invalid --fail-rate "${opts.failRate}". Expected a number between 0 and 1.`,
          );
        }
        const jitterMs = Number(opts.jitter);
        if (!Number.isFinite(jitterMs) || jitterMs < 0) {
          throw new Error(
            `Invalid --jitter "${opts.jitter}". Expected a non-negative number.`,
          );
        }
        const seed =
          opts.chaosSeed !== undefined ? Number(opts.chaosSeed) : undefined;
        if (seed !== undefined && !Number.isFinite(seed)) {
          throw new Error(`Invalid --chaos-seed "${opts.chaosSeed}".`);
        }

        const chaos = {
          failRate,
          jitterMs,
          ...(seed !== undefined ? { seed } : {}),
          injectErrors: parseInjectErrorRules(opts.injectError),
          timeoutTools: parseTimeoutToolRules(opts.timeoutTool),
        };

        if (opts.port !== undefined) {
          const port = Number(opts.port);
          if (!Number.isInteger(port) || port < 0) {
            throw new Error(`Invalid --port "${opts.port}".`);
          }
          const server = await replayHttpSession({
            cassettePath: opts.cassette,
            port,
            mode: opts.mode as MatchMode,
            latencyMs,
            failOnMiss: Boolean(opts.failOnMiss),
            sse: Boolean(opts.sse),
            chaos,
          });
          process.stdout.write(
            `${pc.green('mcp-vcr HTTP replay server listening')} at ${pc.cyan(server.url)}\nPress Ctrl+C to stop.\n`,
          );
          await new Promise<void>((resolve) => {
            const done = () => {
              void server.close().then((stats) => {
                process.exitCode = stats.exitCode;
                resolve();
              });
            };
            process.once('SIGINT', done);
            process.once('SIGTERM', done);
          });
          return;
        }

        const result = await replaySession({
          cassettePath: opts.cassette,
          mode: opts.mode as MatchMode,
          latencyMs,
          failOnMiss: Boolean(opts.failOnMiss),
          chaos,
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
    .option(
      '--target <url>',
      'Verify a live Streamable HTTP / SSE MCP server URL instead of spawning a stdio command',
    )
    .option(
      '-u, --update',
      'Update cassette responses in place when live responses drift (preserves redaction)',
      false,
    )
    .option(
      '--format <format>',
      'Report output format: text, markdown, junit, json, or html',
      'text',
    )
    .option(
      '--report-file <path>',
      'Write formatted verification report to a file',
    )
    .option(
      '--github-summary',
      'Append Markdown verification summary to $GITHUB_STEP_SUMMARY when running in GitHub Actions',
      false,
    )
    .option(
      '--validate-schema',
      'Also validate live responses against the MCP JSON-RPC 2.0 specification',
      false,
    )
    .passThroughOptions()
    .argument('[command...]', 'Target stdio MCP server command and arguments')
    .action(
      async (
        commandParts: string[],
        opts: {
          cassette: string;
          ignoreFields?: string;
          timeout: string;
          target?: string;
          update?: boolean;
          format: string;
          reportFile?: string;
          githubSummary?: boolean;
          validateSchema?: boolean;
        },
      ) => {
        if (!isReportFormat(opts.format)) {
          throw new Error(
            `Invalid --format "${opts.format}". Expected text, markdown, junit, json, or html.`,
          );
        }

        const [command, ...args] = commandParts;
        if (!opts.target && !command) {
          throw new Error(
            'Missing target MCP server command (or pass --target <url> for HTTP/SSE mode)',
          );
        }

        const timeoutMs = Number(opts.timeout);
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
          throw new Error(
            `Invalid --timeout "${opts.timeout}". Expected a positive number.`,
          );
        }

        const result = await verifySession({
          cassettePath: opts.cassette,
          ...(opts.target ? { targetUrl: opts.target } : { command, args }),
          ignoreFields: parseCommaList(opts.ignoreFields),
          timeoutMs,
          update: Boolean(opts.update),
          format: opts.format as ReportFormat,
          reportFile: opts.reportFile,
          githubSummary: Boolean(opts.githubSummary),
          validateSchema: Boolean(opts.validateSchema),
        });
        process.exitCode = result.exitCode;
      },
    );

  program
    .command('inspect')
    .description(
      'Profile cassette payload sizes, estimated LLM token bloat, latency, and redaction counts',
    )
    .requiredOption('--cassette <path>', 'Cassette file path (.yaml or .json)')
    .option(
      '--token-budget <tokens>',
      'Warn on interactions exceeding this estimated token count',
      '2000',
    )
    .option('--json', 'Output inspection profile as JSON', false)
    .action((opts: { cassette: string; tokenBudget: string; json?: boolean }) => {
      const budget = Number(opts.tokenBudget);
      if (!Number.isFinite(budget) || budget <= 0) {
        throw new Error(`Invalid --token-budget "${opts.tokenBudget}".`);
      }
      const cassette = loadCassette(opts.cassette);
      const result = inspectCassette(cassette, budget);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(formatInspectReport(result));
      }
    });

  program
    .command('audit')
    .description(
      'Scan a cassette for unredacted secrets/tokens (ideal for pre-commit and CI security gates)',
    )
    .requiredOption('--cassette <path>', 'Cassette file path (.yaml or .json)')
    .option(
      '--redact <keys>',
      'Additional comma-separated sensitive field names to audit',
    )
    .option('--fix', 'Redact any discovered secrets in place and save cassette', false)
    .option('--json', 'Output audit result as JSON', false)
    .action(
      (opts: {
        cassette: string;
        redact?: string;
        fix?: boolean;
        json?: boolean;
      }) => {
        const extraKeys = parseRedactKeys(opts.redact);
        if (opts.fix) {
          const { fixedCount } = fixCassetteSecrets(opts.cassette, extraKeys);
          const updated = auditCassette(loadCassette(opts.cassette), extraKeys);
          if (opts.json) {
            process.stdout.write(
              `${JSON.stringify({ fixedCount, ...updated }, null, 2)}\n`,
            );
          } else {
            process.stdout.write(
              fixedCount > 0
                ? `${pc.green(`Redacted ${fixedCount} unredacted field(s) in ${opts.cassette}.`)}\n`
                : `${pc.green(`No unredacted secrets found in ${opts.cassette}.`)}\n`,
            );
          }
          process.exitCode = updated.clean ? 0 : 1;
          return;
        }

        const result = auditCassette(loadCassette(opts.cassette), extraKeys);
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          process.stdout.write(formatAuditReport(result));
        }
        process.exitCode = result.clean ? 0 : 1;
      },
    );

  program
    .command('lint')
    .description(
      'Validate recorded MCP responses against JSON-RPC 2.0 and MCP protocol schemas',
    )
    .requiredOption('--cassette <path>', 'Cassette file path (.yaml or .json)')
    .option('--strict', 'Treat schema warnings (such as missing descriptions) as errors', false)
    .option('--json', 'Output schema lint result as JSON', false)
    .action((opts: { cassette: string; strict?: boolean; json?: boolean }) => {
      const result = validateCassetteSchema(loadCassette(opts.cassette));
      const failed = opts.strict
        ? result.errorCount > 0 || result.warningCount > 0
        : !result.valid;
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(formatSchemaReport(result));
      }
      process.exitCode = failed ? 1 : 0;
    });

  program
    .command('diff')
    .description(
      'Compare two recorded cassettes offline and report drift (text, markdown, junit, json, or html)',
    )
    .argument('<cassetteA>', 'Baseline cassette file path')
    .argument('<cassetteB>', 'Comparison cassette file path')
    .option(
      '--ignore-fields <fields>',
      'Comma-separated field names or dot-paths to ignore during diffing',
    )
    .option(
      '--format <format>',
      'Report output format: text, markdown, junit, json, or html',
      'text',
    )
    .option('--report-file <path>', 'Write formatted diff report to a file')
    .option(
      '--github-summary',
      'Append Markdown summary to $GITHUB_STEP_SUMMARY',
      false,
    )
    .action(
      (
        cassetteA: string,
        cassetteB: string,
        opts: {
          ignoreFields?: string;
          format: string;
          reportFile?: string;
          githubSummary?: boolean;
        },
      ) => {
        if (!isReportFormat(opts.format)) {
          throw new Error(
            `Invalid --format "${opts.format}". Expected text, markdown, junit, json, or html.`,
          );
        }
        const res = diffCassettes({
          leftPath: cassetteA,
          rightPath: cassetteB,
          ignoreFields: parseCommaList(opts.ignoreFields),
          format: opts.format,
          reportFile: opts.reportFile,
          githubSummary: Boolean(opts.githubSummary),
        });
        process.exitCode = res.exitCode;
      },
    );

  program
    .command('wrap')
    .description(
      'Wrap an MCP server entry in Claude Desktop / Cursor / Windsurf config to record live traffic',
    )
    .option('--config <path>', 'Path to claude_desktop_config.json or .cursor/mcp.json')
    .option(
      '--client <client>',
      'Auto-detect config path for client: claude, cursor, or windsurf',
    )
    .option('--server <name>', 'Server key inside mcpServers')
    .option('--cassette <path>', 'Output cassette path for recorded session')
    .option('--list', 'List servers in the client config without modifying it', false)
    .option('--redact <keys>', 'Comma-separated keys to redact during recording')
    .option('--strict', 'Enable --strict recording mode', false)
    .option('--bin <command>', 'mcp-vcr executable override (default: npx)')
    .action(
      (opts: {
        config?: string;
        client?: string;
        server?: string;
        cassette?: string;
        list?: boolean;
        redact?: string;
        strict?: boolean;
        bin?: string;
      }) => {
        const configPath = resolveTargetConfigPath(opts);
        if (opts.list) {
          const servers = listClientConfigServers(configPath);
          if (servers.length === 0) {
            process.stdout.write(`No mcpServers found in ${configPath}\n`);
            return;
          }
          for (const srv of servers) {
            const state = srv.wrapped ? pc.yellow('[wrapped]') : pc.green('[raw]');
            process.stdout.write(`  ${state} ${pc.bold(srv.name)} -> ${srv.command}\n`);
          }
          return;
        }
        if (!opts.server || !opts.cassette) {
          throw new Error(
            'wrap requires --server <name> and --cassette <path> (or pass --list).',
          );
        }
        const res = wrapClientConfig({
          configPath,
          serverName: opts.server,
          cassettePath: opts.cassette,
          redactKeys: parseRedactKeys(opts.redact),
          strict: Boolean(opts.strict),
          vcrBin: opts.bin,
        });
        process.stdout.write(
          `${pc.green('Wrapped')} "${res.serverName}" in ${res.configPath} -> recording to ${res.cassettePath}\n`,
        );
      },
    );

  program
    .command('unwrap')
    .description(
      'Restore an MCP server entry previously wrapped with mcp-vcr wrap',
    )
    .option('--config <path>', 'Path to claude_desktop_config.json or .cursor/mcp.json')
    .option(
      '--client <client>',
      'Auto-detect config path for client: claude, cursor, or windsurf',
    )
    .requiredOption('--server <name>', 'Server key inside mcpServers')
    .action((opts: { config?: string; client?: string; server: string }) => {
      const configPath = resolveTargetConfigPath(opts);
      const res = unwrapClientConfig({
        configPath,
        serverName: opts.server,
      });
      process.stdout.write(
        `${pc.green('Restored')} original command for "${res.serverName}" in ${res.configPath}\n`,
      );
    });

  program
    .command('ui')
    .description(
      'Start a local interactive web UI to browse cassette interactions, token profiles, and diffs',
    )
    .requiredOption('--cassette <path>', 'Primary cassette file path (.yaml or .json)')
    .option('--compare <path>', 'Optional second cassette file to view side-by-side diffs')
    .option('--port <port>', 'HTTP port for local UI server (default: 4318)', '4318')
    .action(
      async (opts: { cassette: string; compare?: string; port: string }) => {
        const port = Number(opts.port);
        if (!Number.isInteger(port) || port < 0) {
          throw new Error(`Invalid --port "${opts.port}".`);
        }
        const handle = await startUiServer({
          cassettePath: opts.cassette,
          comparePath: opts.compare,
          port,
        });
        process.stdout.write(
          `${pc.green('mcp-vcr UI running')} at ${pc.cyan(handle.url)}\nPress Ctrl+C to stop.\n`,
        );
        await new Promise<void>((resolve) => {
          const done = () => {
            void handle.close().then(() => resolve());
          };
          process.once('SIGINT', done);
          process.once('SIGTERM', done);
        });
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
