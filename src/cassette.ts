import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { Cassette } from './types.js';

function isJsonPath(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.json';
}

export function loadCassette(filePath: string): Cassette {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Cassette file not found: ${resolved}`);
  }

  const raw = fs.readFileSync(resolved, 'utf8');
  const parsed: unknown = isJsonPath(resolved)
    ? JSON.parse(raw)
    : YAML.parse(raw);

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`Invalid cassette format in ${resolved}`);
  }

  const candidate = parsed as Partial<Cassette>;
  if (candidate.version !== 1) {
    throw new Error(
      `Unsupported cassette version in ${resolved}: expected 1, got ${String(candidate.version)}`,
    );
  }
  if (!Array.isArray(candidate.interactions)) {
    throw new Error(
      `Invalid cassette format in ${resolved}: "interactions" must be an array`,
    );
  }

  return {
    version: 1,
    meta: candidate.meta ?? { recordedAt: new Date(0).toISOString() },
    interactions: candidate.interactions,
  };
}

export function saveCassette(filePath: string, cassette: Cassette): void {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true });

  const serialized = isJsonPath(resolved)
    ? `${JSON.stringify(cassette, null, 2)}\n`
    : YAML.stringify(cassette, {
        lineWidth: 0,
      });

  fs.writeFileSync(resolved, serialized, 'utf8');
}
