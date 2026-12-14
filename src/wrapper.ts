import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type ClientAppName = 'claude' | 'cursor' | 'windsurf';

export function resolveClientConfigPath(
  client: ClientAppName,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  switch (client) {
    case 'claude': {
      if (platform === 'win32') {
        const appData = env['APPDATA'] ?? p.join(homeDir, 'AppData', 'Roaming');
        return p.join(appData, 'Claude', 'claude_desktop_config.json');
      }
      if (platform === 'darwin') {
        return p.join(
          homeDir,
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json',
        );
      }
      return p.join(homeDir, '.config', 'Claude', 'claude_desktop_config.json');
    }
    case 'cursor':
      return p.join(homeDir, '.cursor', 'mcp.json');
    case 'windsurf':
      return p.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json');
  }
}

export function listClientConfigServers(
  configPath: string,
): Array<{ name: string; command: string; wrapped: boolean }> {
  const { config } = readConfig(configPath);
  const servers = config.mcpServers ?? {};
  return Object.entries(servers).map(([name, entry]) => ({
    name,
    command: entry.command ?? '',
    wrapped: Boolean(entry._mcpVcrOriginal),
  }));
}

export interface McpServerEntry {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  _mcpVcrOriginal?: {
    command: string;
    args?: string[];
  };
  [key: string]: unknown;
}

export interface ClientMcpConfig {
  mcpServers?: Record<string, McpServerEntry>;
  [key: string]: unknown;
}

export interface WrapConfigOptions {
  configPath: string;
  serverName: string;
  cassettePath: string;
  redactKeys?: string[];
  strict?: boolean;
  vcrBin?: string;
}

export interface UnwrapConfigOptions {
  configPath: string;
  serverName: string;
}

function readConfig(configPath: string): {
  resolved: string;
  config: ClientMcpConfig;
} {
  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Client config file not found: ${resolved}`);
  }
  const raw = fs.readFileSync(resolved, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Invalid JSON object in ${resolved}`);
  }
  return { resolved, config: parsed as ClientMcpConfig };
}

export function wrapClientConfig(options: WrapConfigOptions): {
  configPath: string;
  serverName: string;
  cassettePath: string;
} {
  const { resolved, config } = readConfig(options.configPath);
  const servers = config.mcpServers;
  if (!servers || !servers[options.serverName]) {
    throw new Error(
      `Server "${options.serverName}" not found under mcpServers in ${resolved}`,
    );
  }

  const entry = servers[options.serverName]!;
  if (entry._mcpVcrOriginal) {
    throw new Error(
      `Server "${options.serverName}" is already wrapped by mcp-vcr. Run unwrap first.`,
    );
  }

  const originalCommand = entry.command;
  const originalArgs = Array.isArray(entry.args) ? [...entry.args] : [];
  if (!originalCommand) {
    throw new Error(
      `Server "${options.serverName}" is missing a "command" field.`,
    );
  }

  entry._mcpVcrOriginal = {
    command: originalCommand,
    ...(entry.args !== undefined ? { args: originalArgs } : {}),
  };

  const vcrArgs: string[] = [];
  const vcrBin = options.vcrBin ?? 'npx';
  if (vcrBin === 'npx') {
    vcrArgs.push('-y', 'mcp-vcr');
  }
  vcrArgs.push('record', '--cassette', options.cassettePath);

  if (options.redactKeys && options.redactKeys.length > 0) {
    vcrArgs.push('--redact', options.redactKeys.join(','));
  }
  if (options.strict) {
    vcrArgs.push('--strict');
  }
  vcrArgs.push('--', originalCommand, ...originalArgs);

  entry.command = vcrBin;
  entry.args = vcrArgs;

  fs.writeFileSync(resolved, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return {
    configPath: resolved,
    serverName: options.serverName,
    cassettePath: options.cassettePath,
  };
}

export function unwrapClientConfig(options: UnwrapConfigOptions): {
  configPath: string;
  serverName: string;
} {
  const { resolved, config } = readConfig(options.configPath);
  const servers = config.mcpServers;
  if (!servers || !servers[options.serverName]) {
    throw new Error(
      `Server "${options.serverName}" not found under mcpServers in ${resolved}`,
    );
  }

  const entry = servers[options.serverName]!;
  const orig = entry._mcpVcrOriginal;
  if (!orig) {
    throw new Error(
      `Server "${options.serverName}" is not currently wrapped by mcp-vcr.`,
    );
  }

  entry.command = orig.command;
  if (orig.args !== undefined) {
    entry.args = [...orig.args];
  } else {
    delete entry.args;
  }
  delete entry._mcpVcrOriginal;

  fs.writeFileSync(resolved, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return {
    configPath: resolved,
    serverName: options.serverName,
  };
}
