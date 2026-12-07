import { ENDPOINTS, type Endpoint } from '@wordplay/api-client';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../src/http/openapi.ts';

/**
 * Shared PRD §4 contract test: the typed client (`@wordplay/api-client`) and the server's
 * routes (as published in OpenAPI) describe the same operations with the same rules.
 */
interface Operation {
  security?: unknown[];
  parameters?: { in: string; name: string; required?: boolean }[];
  requestBody?: unknown;
  responses: Record<string, unknown>;
}

const OPS_ONLY = new Set(['GET /health/ready']);

const doc = buildOpenApiDocument();
const operations = new Map<string, Operation>();
for (const [path, item] of Object.entries(doc.paths ?? {})) {
  for (const [method, op] of Object.entries(item as Record<string, Operation>)) {
    const key = `${method.toUpperCase()} ${path}`;
    if (!OPS_ONLY.has(key)) operations.set(key, op);
  }
}
const endpoints = new Map<string, [string, Endpoint]>(
  Object.entries(ENDPOINTS).map(([name, ep]) => [`${ep.method} ${ep.path}`, [name, ep]]),
);

describe('api-client ↔ server routes', () => {
  it('list the same operations', () => {
    expect([...endpoints.keys()].sort()).toEqual([...operations.keys()].sort());
  });

  for (const [key, [name, ep]] of endpoints) {
    it(`${name}: ${key} agrees on auth, CSRF, idempotency, body and success status`, () => {
      const op = operations.get(key);
      expect(op).toBeDefined();
      if (op === undefined) return;
      const headers = new Set(
        (op.parameters ?? []).filter((p) => p.in === 'header').map((p) => p.name),
      );
      expect(ep.auth).toBe((op.security?.length ?? 0) > 0);
      expect(headers.has(CSRF_HEADER)).toBe(ep.auth && ep.method !== 'GET');
      expect(headers.has(IDEMPOTENCY_HEADER)).toBe(ep.idempotent === true);
      expect(ep.body !== undefined).toBe(op.requestBody !== undefined);
      const success = Object.keys(op.responses).filter((s) => s.startsWith('2'));
      expect(success.includes('204')).toBe(ep.response === null);
    });
  }
});
