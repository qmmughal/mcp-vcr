import { describe, expect, it } from 'vitest';
import {
  REDACTED_PLACEHOLDER,
  createRedactor,
  parseRedactKeys,
} from '../src/redactor.js';

describe('createRedactor', () => {
  it('masks default sensitive keys and bearer/API key patterns without mutating source', () => {
    const redactor = createRedactor();
    const original = {
      headers: {
        Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig12345678',
        'X-API-Key': 'my-secret-header',
      },
      config: {
        password: 'super-secret-password',
        apiKey: 'sk-proj-1234567890abcdef',
        nested: 'Auth with Bearer token_abcdef12345 and ghp_1234567890123456789012',
        dbUrl: 'postgres://admin:s3cr3tPass@db.example.com:5432/app',
        safeField: 'hello world',
      },
    };

    const redacted = redactor.redact(original);

    expect(original.config.password).toBe('super-secret-password');
    expect(redacted.headers.Authorization).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.headers['X-API-Key']).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.config.password).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.config.apiKey).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.config.nested).toContain(`Bearer ${REDACTED_PLACEHOLDER}`);
    expect(redacted.config.nested).not.toContain('ghp_1234567890');
    expect(redacted.config.dbUrl).toBe(
      `postgres://admin:${REDACTED_PLACEHOLDER}@db.example.com:5432/app`,
    );
    expect(redacted.config.safeField).toBe('hello world');
  });

  it('masks custom comma-separated --redact keys case-insensitively', () => {
    const customKeys = parseRedactKeys('tenantId, SessionCookie , customSecret');
    const redactor = createRedactor(customKeys);

    const payload = {
      tenantid: 'tenant-999',
      sessionCookie: { raw: 'abc' },
      customSecret: 12345,
      publicName: 'mcp-vcr',
    };

    const redacted = redactor.redact(payload);
    expect(redacted.tenantid).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.sessionCookie).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.customSecret).toBe(REDACTED_PLACEHOLDER);
    expect(redacted.publicName).toBe('mcp-vcr');
  });
});
