import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import { fakeFetch } from './helpers';
import type { CapturedRequest } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

/**
 * Every expectation comes from test/fixtures/golden-signatures-v2.json, which the server's own
 * signing code produces. A call passes a `Date` where an
 * argument is the string `@date:YYYY-MM-DD`.
 */
const RESPONSES: Record<string, unknown> = {
  list: {
    success: true,
    data: [],
    meta: { current_page: 1, last_page: 1, per_page: 20, total: 0 },
  },
  delete: { success: true, data: { deleted: true } },
  stats: { success: true, data: { range: { from: null, to: null, timezone: 'UTC' } } },
  retrieveStats: { success: true, data: { range: { from: null, to: null, timezone: 'UTC' } } },
  top: {
    success: true,
    data: {
      range: { from: null, to: null, timezone: 'UTC' },
      limit: 10,
      products: [],
      customers: [],
    },
  },
};

const HTTP_METHOD: Record<string, string> = {
  list: 'GET',
  retrieve: 'GET',
  stats: 'GET',
  retrieveStats: 'GET',
  top: 'GET',
  create: 'POST',
  update: 'PATCH',
  delete: 'DELETE',
};

function reviveDates(value: unknown): unknown {
  if (typeof value === 'string' && value.startsWith('@date:')) {
    return new Date(`${value.slice(6)}T00:00:00Z`);
  }

  if (Array.isArray(value)) {
    return value.map(reviveDates);
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reviveDates(v)]));
  }

  return value;
}

function carried(call: CapturedRequest, transport: string): Record<string, unknown> {
  return transport === 'query'
    ? Object.fromEntries(new URL(call.url).searchParams)
    : (JSON.parse(call.body!) as Record<string, unknown>);
}

function asObject(value: unknown): Record<string, unknown> {
  return Array.isArray(value) ? {} : (value as Record<string, unknown>);
}

describe('products and customers against the server signatures', () => {
  for (const testCase of golden.records) {
    it(`signs "${testCase.name}" as the server does`, async () => {
      const { fetch, calls } = fakeFetch(() => ({
        json: RESPONSES[testCase.method] ?? { success: true, data: {} },
      }));
      const getpayin = new GetpayinClient({
        publicToken: 'pub_token',
        hashToken: golden.hashToken,
        fetch,
        maxRetries: 0,
      });
      const resource = getpayin[testCase.resource as 'products'] as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await resource[testCase.method]!(...(reviveDates(testCase.args) as unknown[]));

      const call = calls[0]!;
      const { token, signature_v2, ...rest } = carried(call, testCase.transport);

      expect(call.method).toBe(HTTP_METHOD[testCase.method]);
      expect(new URL(call.url).pathname).toContain('/api/v2/integration/');
      expect(token).toBe('pub_token');
      expect(signature_v2).toBe(testCase.signature_v2);
      expect(rest).toEqual(asObject(testCase.sent));
      expect(rest).not.toHaveProperty('signature');
    });
  }
});
