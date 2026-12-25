import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../src/config';
import {
  GetpayinApiError,
  GetpayinConflictError,
  GetpayinConnectionError,
  GetpayinIdempotencyKeyError,
  GetpayinNotFoundError,
  GetpayinValidationError,
} from '../src/errors';
import { execute } from '../src/http';
import { fakeConfig, fakeFetch } from './helpers';

describe('execute', () => {
  it('returns the data payload of a success envelope', async () => {
    const { fetch } = fakeFetch(() => ({ json: { success: true, data: { foo: 'bar' } } }));
    const result = await execute<{ foo: string }>(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    });

    expect(result).toEqual({ foo: 'bar' });
  });

  it('sends JSON body and Content-Type for POST', async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: {} } }));
    await execute(fakeConfig({ fetch }), { method: 'POST', path: '/x', body: { a: '1' } });

    expect(calls[0]?.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({ a: '1' });
  });

  it('appends query params and omits a body for GET', async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: {} } }));
    await execute(fakeConfig({ fetch }), {
      method: 'GET',
      path: '/api/v2/integration/recurring/M1',
      query: { token: 'pub', signature: 'sig+/=' },
    });

    expect(calls[0]?.url).toContain('/recurring/M1?');
    expect(calls[0]?.url).toContain('token=pub');
    expect(calls[0]?.url).toContain('signature=sig%2B%2F%3D');
    expect(calls[0]?.body).toBeUndefined();
  });

  it('forwards the Idempotency-Key header when provided', async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: {} } }));
    await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
      idempotencyKey: 'key-123',
    });

    expect(calls[0]?.headers['Idempotency-Key']).toBe('key-123');
  });

  it('throws GetpayinApiError with message and status on a non-2xx response', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 422,
      json: { success: false, message: 'Invalid signature.' },
    }));

    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e) => e)) as GetpayinApiError;

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error.status).toBe(422);
    expect(error.message).toBe('Invalid signature.');
  });

  it('throws GetpayinApiError on a 200 body with success:false', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 200,
      json: { success: false, message: 'nope', errors: { x: ['y'] } },
    }));

    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e) => e)) as GetpayinApiError;

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error.errors).toEqual({ x: ['y'] });
  });

  it('surfaces a feature-disabled 403 as GetpayinApiError with status, message, and isForbidden', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 403,
      json: {
        success: false,
        message:
          'Card tokenization is not enabled for your account. Please contact the business team.',
      },
    }));

    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e) => e)) as GetpayinApiError;

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error.status).toBe(403);
    expect(error.isForbidden).toBe(true);
    expect(error.message).toContain('not enabled');
  });

  it('maps a recurring resume 403 whose message is nested under data', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 403,
      json: {
        data: { message: 'Recurring payments is disabled for this company.' },
        success: false,
      },
    }));

    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e) => e)) as GetpayinApiError;

    expect(error.isForbidden).toBe(true);
    expect(error.message).toBe('Recurring payments is disabled for this company.');
  });

  it('flags idempotency conflicts (409)', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 409,
      json: { data: null, success: false, message: 'dup' },
    }));
    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e) => e)) as GetpayinApiError;

    expect(error.isIdempotencyConflict).toBe(true);
    expect(error.message).toBe('dup');
  });

  it('falls back to data.message when the top-level message is absent', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 409,
      json: { data: { message: 'nested dup' }, success: false },
    }));
    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e) => e)) as GetpayinApiError;

    expect(error.message).toBe('nested dup');
  });

  it('wraps network failures in GetpayinConnectionError', async () => {
    const fetch: FetchLike = async () => {
      throw new Error('ECONNREFUSED');
    };

    await expect(
      execute(fakeConfig({ fetch }), { method: 'POST', path: '/x', body: {} }),
    ).rejects.toBeInstanceOf(GetpayinConnectionError);
  });

  it('does not send the request when the caller signal is already aborted', async () => {
    let sent = false;
    const fetch: FetchLike = async () => {
      sent = true;

      throw new Error('should never be reached');
    };

    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/api/integration/refund',
      body: {},
      signal: AbortSignal.abort(),
    }).catch((e) => e)) as GetpayinConnectionError;

    expect(sent).toBe(false);
    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect(error.message).toContain('aborted before it was sent');
  });

  it('aborts an in-flight request when the caller signal fires', async () => {
    const controller = new AbortController();
    const fetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        setTimeout(() => controller.abort(), 5);
      });

    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
      signal: controller.signal,
    }).catch((e) => e)) as GetpayinConnectionError;

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect(error.message).toContain('failed');
  });

  it('times out and throws GetpayinConnectionError', async () => {
    const fetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });

    const error = (await execute(fakeConfig({ fetch, timeoutMs: 10 }), {
      method: 'POST',
      path: '/slow',
      body: {},
    }).catch((e) => e)) as GetpayinConnectionError;

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect(error.message).toContain('timed out');
  });

  it('throws a typed not-found error for 404 and exposes the message', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 404,
      json: { success: false, data: { message: 'Product not found for this integration.' } },
    }));
    const error = (await execute(fakeConfig({ fetch }), {
      method: 'GET',
      path: '/x',
    }).catch((e) => e)) as GetpayinNotFoundError;

    expect(error).toBeInstanceOf(GetpayinNotFoundError);
    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error.isNotFound).toBe(true);
    expect(error.status).toBe(404);
    expect(error.message).toBe('Product not found for this integration.');
  });

  it('throws a typed conflict error for 409 and exposes the message', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 409,
      json: { success: false, data: { message: 'This product is still on a pay request.' } },
    }));
    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e) => e)) as GetpayinConflictError;

    expect(error).toBeInstanceOf(GetpayinConflictError);
    expect(error.isIdempotencyConflict).toBe(true);
    expect(error.message).toBe('This product is still on a pay request.');
  });

  it('throws a typed idempotency key error for 422 under idempotency_key', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 422,
      json: {
        success: false,
        message: 'The given data was invalid.',
        errors: {
          idempotency_key: [
            'This Idempotency-Key was already used for a different request. Send a new key for a new request.',
          ],
        },
      },
    }));
    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/api/v2/integration/init',
      body: {},
      idempotencyKey: 'key-1',
    }).catch((e) => e)) as GetpayinIdempotencyKeyError;

    expect(error).toBeInstanceOf(GetpayinIdempotencyKeyError);
    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error.isIdempotencyKeyRejected).toBe(true);
    expect(error.status).toBe(422);
    expect(error.message).toBe(
      'This Idempotency-Key was already used for a different request. Send a new key for a new request.',
    );
    expect(error.errors).toHaveProperty('idempotency_key');
  });

  it('leaves every other 422 a plain API error', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 422,
      json: { success: false, message: 'Invalid signature.', errors: { signature: ['x'] } },
    }));
    const error = (await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e) => e)) as GetpayinApiError;

    expect(error).not.toBeInstanceOf(GetpayinIdempotencyKeyError);
    expect(error.isIdempotencyKeyRejected).toBe(false);
    expect(error.message).toBe('Invalid signature.');
  });

  it('does not retry a 422 idempotency refusal', async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 422,
      json: { success: false, errors: { idempotency_key: ['used'] } },
    }));

    await execute(fakeConfig({ fetch }), {
      method: 'POST',
      path: '/x',
      body: {},
      idempotencyKey: 'key-1',
    }).catch(() => undefined);

    expect(calls).toHaveLength(1);
  });
});

describe('Idempotency-Key validation', () => {
  const post = (idempotencyKey: string) => ({
    method: 'POST' as const,
    path: '/x',
    body: {},
    idempotencyKey,
  });

  it('refuses a key longer than 64 characters before anything is sent', async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: {} } }));

    const error = (await execute(fakeConfig({ fetch }), post('k'.repeat(65))).catch(
      (e) => e,
    )) as GetpayinValidationError;

    expect(error).toBeInstanceOf(GetpayinValidationError);
    expect(error.field).toBe('idempotencyKey');
    expect(calls).toHaveLength(0);
  });

  it('accepts a key of exactly 64 characters', async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: {} } }));

    await execute(fakeConfig({ fetch }), post('k'.repeat(64)));

    expect(calls[0]?.headers['Idempotency-Key']).toBe('k'.repeat(64));
  });

  it.each([
    ['a non-ASCII character', 'order-\u20AC'],
    ['a line break', 'order\r\nX-Injected: 1'],
    ['a control character', 'order\u0007'],
    ['a leading space', ' order'],
    ['a trailing space', 'order '],
    ['a leading tab', '\torder'],
    ['a DEL character', 'order\u007F'],
  ])('refuses a key with %s before anything is sent', async (_label, key) => {
    const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: {} } }));

    const error = (await execute(fakeConfig({ fetch }), post(key)).catch(
      (e) => e,
    )) as GetpayinValidationError;

    expect(error).toBeInstanceOf(GetpayinValidationError);
    expect(error.field).toBe('idempotencyKey');
    expect(calls).toHaveLength(0);
  });

  it('accepts printable ASCII, spaces inside included', async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: {} } }));

    await execute(fakeConfig({ fetch }), post('order 42/a:b_c-~!'));

    expect(calls[0]?.headers['Idempotency-Key']).toBe('order 42/a:b_c-~!');
  });

  it('treats a blank key as no key: not sent, and the request is not retried', async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 503,
      json: { success: false, message: 'down' },
    }));

    await execute(fakeConfig({ fetch, maxRetries: 2 }), post('   ')).catch(() => undefined);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers['Idempotency-Key']).toBeUndefined();
  });
});
