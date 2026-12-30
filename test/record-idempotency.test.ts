import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import { GetpayinIdempotencyKeyError } from '../src/errors';
import type { FetchLike } from '../src/config';
import { fakeFetch } from './helpers';
import type { CapturedRequest } from './helpers';

const PRODUCT = { id: 'p1', name: 'X', price: 100, currency: 'USD', images: [] };

function key(call: CapturedRequest): string | undefined {
  return call.headers['Idempotency-Key'];
}

function client(fetch: FetchLike, maxRetries = 2): GetpayinClient {
  return new GetpayinClient({ publicToken: 'pub', hashToken: 'secret', fetch, maxRetries });
}

const product = { name: 'X', price: 100, currency: 'USD' };
const customer = { firstName: 'John', lastName: 'Doe' };

describe('Idempotency-Key on products.create and customers.create', () => {
  it('sends the key the caller gave', async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 201,
      json: { success: true, data: PRODUCT },
    }));

    await client(fetch).products.create(product, { idempotencyKey: 'order-1' });
    await client(fetch).customers.create(customer, { idempotencyKey: 'order-2' });

    expect(key(calls[0]!)).toBe('order-1');
    expect(key(calls[1]!)).toBe('order-2');
  });

  it.each(['', '   '])('makes a key when the caller gives %j', async (given) => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 201,
      json: { success: true, data: PRODUCT },
    }));

    await client(fetch).products.create(product, { idempotencyKey: given });

    expect(key(calls[0]!)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('retries a create after a 5xx with the same generated key', async () => {
    let attempt = 0;
    const { fetch, calls } = fakeFetch(() => {
      attempt++;

      return attempt < 3
        ? { status: 503, json: { success: false } }
        : { status: 201, json: { success: true, data: PRODUCT } };
    });

    const created = await client(fetch).products.create(product);

    expect(created.id).toBe('p1');
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map(key)).size).toBe(1);
    expect(key(calls[0]!)).toBeDefined();
  });

  it('retries a customer create after a timeout with the same generated key', async () => {
    const calls: CapturedRequest[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });

      if (calls.length === 1) {
        throw new Error('socket hang up');
      }

      return {
        status: 201,
        ok: true,
        headers: { get: () => null },
        text: async () => JSON.stringify({ success: true, data: { id: 'c1' } }),
      };
    };

    const created = await client(fetch).customers.create(customer);

    expect(created.id).toBe('c1');
    expect(calls).toHaveLength(2);
    expect(key(calls[0]!)).toBe(key(calls[1]!));
  });

  it('keeps the caller key across retries', async () => {
    let attempt = 0;
    const { fetch, calls } = fakeFetch(() => {
      attempt++;

      return attempt === 1
        ? { status: 500, json: { success: false } }
        : { status: 201, json: { success: true, data: PRODUCT } };
    });

    await client(fetch).products.create(product, { idempotencyKey: 'mine' });

    expect(calls.map(key)).toEqual(['mine', 'mine']);
  });

  it('makes a new key for each separate call', async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 201,
      json: { success: true, data: PRODUCT },
    }));
    const getpayin = client(fetch);

    await getpayin.products.create(product);
    await getpayin.products.create(product);

    expect(key(calls[0]!)).not.toBe(key(calls[1]!));
  });

  it('does not make a key for update or delete', async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: PRODUCT } }));
    const getpayin = client(fetch);

    await getpayin.products.update('p1', { price: 5 });
    await getpayin.products.delete('p1');

    expect(key(calls[0]!)).toBeUndefined();
    expect(key(calls[1]!)).toBeUndefined();
  });

  it('maps a reused key with a different body to GetpayinIdempotencyKeyError', async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 422,
      json: {
        success: false,
        message: 'The given data was invalid.',
        errors: {
          idempotency_key: ['This Idempotency-Key was already used for a different request.'],
        },
      },
    }));

    const error = await client(fetch)
      .customers.create(customer, { idempotencyKey: 'k' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinIdempotencyKeyError);
    expect((error as Error).message).toBe(
      'This Idempotency-Key was already used for a different request.',
    );
    expect(calls).toHaveLength(1);
  });

  it('refuses a key over 64 characters before sending', async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: {} }));

    await expect(
      client(fetch).products.create(product, { idempotencyKey: 'k'.repeat(65) }),
    ).rejects.toMatchObject({ field: 'idempotencyKey' });
    expect(calls).toHaveLength(0);
  });
});

describe('update calls carry no key and are not retried', () => {
  it.each([
    ['products.update', (c: GetpayinClient) => c.products.update('p1', { price: 200 })],
    ['customers.update', (c: GetpayinClient) => c.customers.update('c1', { firstName: 'Jane' })],
  ])('sends %s once after a 5xx and sends no Idempotency-Key', async (_name, call) => {
    const { fetch, calls } = fakeFetch(() => ({ status: 503, json: { success: false } }));

    await expect(call(client(fetch, 3))).rejects.toMatchObject({ status: 503 });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('PATCH');
    expect(key(calls[0]!)).toBeUndefined();
  });
});
