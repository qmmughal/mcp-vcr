export const REDACTED_PLACEHOLDER = '<REDACTED>';

const DEFAULT_SENSITIVE_KEYS = new Set([
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'apikey',
  'api_key',
  'api-key',
  'access_token',
  'refresh_token',
  'id_token',
  'authorization',
  'bearer',
  'private_key',
  'client_secret',
  'credential',
  'credentials',
  'x-api-key',
  'secret_key',
  'auth_token',
]);

const VALUE_SECRET_PATTERNS: Array<{
  pattern: RegExp;
  replacement: string | ((...args: string[]) => string);
}> = [
  // Bearer tokens in Authorization headers or text
  {
    pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: `Bearer ${REDACTED_PLACEHOLDER}`,
  },
  // Basic auth credentials inside URLs (https://user:pass@host)
  {
    pattern: /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s]+)(@)/g,
    replacement: `$1${REDACTED_PLACEHOLDER}$3`,
  },
  // Common provider API keys & tokens
  {
    pattern:
      /\b(?:sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{12,}|pk_(?:live|test)_[A-Za-z0-9]{12,}|rk_(?:live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[bpor]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/g,
    replacement: REDACTED_PLACEHOLDER,
  },
  // JWTs (header.payload.signature)
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: REDACTED_PLACEHOLDER,
  },
  // Inline key=value or key: value secrets in plain text
  {
    pattern:
      /\b(password|passwd|pwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|auth[_-]?token|token)\b(\s*[:=]\s*)(["']?)([^\s,"'`;\n]{4,})\3/gi,
    replacement: `$1$2$3${REDACTED_PLACEHOLDER}$3`,
  },
  // JSON-encoded sensitive fields embedded inside string payloads
  {
    pattern:
      /("(?:password|passwd|pwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|token|authorization)"\s*:\s*")([^"]*)(")/gi,
    replacement: `$1${REDACTED_PLACEHOLDER}$3`,
  },
];

function normalizeKey(key: string): string {
  return key.trim().toLowerCase();
}

function isSensitiveKey(key: string, customKeys: Set<string>): boolean {
  const normalized = normalizeKey(key);
  if (customKeys.has(normalized)) {
    return true;
  }
  if (DEFAULT_SENSITIVE_KEYS.has(normalized)) {
    return true;
  }
  const compact = normalized.replace(/[-_]/g, '');
  return (
    compact === 'apikey' ||
    compact === 'accesstoken' ||
    compact === 'refreshtoken' ||
    compact === 'clientsecret' ||
    compact === 'privatekey' ||
    compact === 'secretkey' ||
    compact === 'authtoken'
  );
}

export function redactString(input: string, customKeys: Set<string>): string {
  let result = input;
  for (const { pattern, replacement } of VALUE_SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    result =
      typeof replacement === 'string'
        ? result.replace(pattern, replacement)
        : result.replace(pattern, replacement);
  }

  for (const key of customKeys) {
    if (!key) continue;
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const jsonKeyPattern = new RegExp(`("${escaped}"\\s*:\\s*")([^"]*)(")`, 'gi');
    result = result.replace(jsonKeyPattern, `$1${REDACTED_PLACEHOLDER}$3`);
  }

  return result;
}

export interface Redactor {
  redact<T>(value: T): T;
}

/**
 * Creates a pure deep-cloning secret redactor that never mutates input objects.
 */
export function createRedactor(customKeys: string[] = []): Redactor {
  const customKeySet = new Set(
    customKeys.map(normalizeKey).filter((k) => k.length > 0),
  );

  function redactValue(value: unknown): unknown {
    if (typeof value === 'string') {
      return redactString(value, customKeySet);
    }
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item));
    }
    if (typeof value === 'object' && value !== null) {
      const output: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        if (entry === undefined) {
          continue;
        }
        const normalized = normalizeKey(key);
        if (customKeySet.has(normalized)) {
          output[key] = REDACTED_PLACEHOLDER;
          continue;
        }
        if (isSensitiveKey(key, customKeySet)) {
          if (
            typeof entry === 'string' ||
            typeof entry === 'number' ||
            typeof entry === 'boolean'
          ) {
            output[key] = REDACTED_PLACEHOLDER;
            continue;
          }
        }
        output[key] = redactValue(entry);
      }
      return output;
    }
    return value;
  }

  return {
    redact<T>(value: T): T {
      return redactValue(value) as T;
    },
  };
}

export function parseRedactKeys(raw?: string): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
}
