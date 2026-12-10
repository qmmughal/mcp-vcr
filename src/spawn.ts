import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

export type SpawnedMcpChild = ChildProcessByStdio<Writable, Readable, null>;

function shouldUseShellOnWindows(command: string): boolean {
  if (process.platform !== 'win32') {
    return false;
  }
  const lower = command.toLowerCase();
  if (
    lower === 'node' ||
    command === process.execPath ||
    lower.endsWith('.exe')
  ) {
    return false;
  }
  return true;
}

export function spawnMcpServer(
  command: string,
  args: string[] = [],
): SpawnedMcpChild {
  const useShell = shouldUseShellOnWindows(command);
  return spawn(command, args, {
    stdio: ['pipe', 'pipe', 'inherit'],
    shell: useShell,
    windowsHide: true,
  });
}

export async function terminateChild(
  child: SpawnedMcpChild,
  graceMs = 1500,
): Promise<number> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return child.exitCode ?? 1;
  }

  return new Promise<number>((resolve) => {
    let settled = false;

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(code);
    };

    child.once('exit', (code) => {
      finish(code ?? 0);
    });

    try {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end();
      }
    } catch {
      // Ignore already-closed stdin errors.
    }

    const timer = setTimeout(() => {
      if (!settled) {
        try {
          child.kill();
        } catch {
          // Ignore if already exited.
        }
        setTimeout(() => finish(child.exitCode ?? 0), 250);
      }
    }, graceMs);
  });
}
