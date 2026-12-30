import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../src/config';
import { GetpayinApiError, GetpayinConnectionError } from '../src/errors';
import { execute } from '../src/http';
import { fakeConfig } from './helpers';

/**
 * A fetch whose headers arrive at once. The body is built per call by `body`,
 * which gets the request's abort signal the way a real fetch body does.
 */
function fetchWithBody(
  status: number,
  body: (signal: AbortSignal | undefined) => Promise<string>,
): { fetch: FetchLike; calls: { count: number; keys: Array<string | undefined> } } {
  const calls = { count: 0, keys: [] as Array<string | undefined> };

  const fetch: FetchLike = async (_url, init) => {
    calls.count++;
    calls.keys.push(init.headers['Idempotency-Key']);

    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: () => null },
      text: () => body(init.signal),
    };
  };

  return { fetch, calls };
}

function stalled(signal: AbortSignal | undefined): Promise<string> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
}

function cutOff(): Promise<string> {
  return Promise.reject(new TypeError('terminated'));
}

describe('reading the response body', () => {
  it('times out a body that stalls after the headers', async () => {
    const { fetch, calls } = fetchWithBody(200, stalled);
    const started = Date.now();

    const error = await execute(fakeConfig({ fetch, timeoutMs: 50, maxRetries: 0 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect((error as Error).message).toContain('timed out after 50ms');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls.count).toBe(1);
  });

  it('retries a keyed call whose body stalled, with the same key', async () => {
    const { fetch, calls } = fetchWithBody(200, stalled);

    const error = await execute(fakeConfig({ fetch, timeoutMs: 30, maxRetries: 2 }), {
      method: 'POST',
      path: '/x',
      body: {},
      idempotencyKey: 'key-1',
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect(calls.keys).toEqual(['key-1', 'key-1', 'key-1']);
  });

  it('turns a cut-off 422 body into a connection error, not an API error', async () => {
    const { fetch } = fetchWithBody(422, cutOff);

    const error = await execute(fakeConfig({ fetch, maxRetries: 0 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect(error).not.toBeInstanceOf(GetpayinApiError);
  });

  it('retries a keyed call whose 2xx body was cut off, with the same key', async () => {
    let attempt = 0;
    const { fetch, calls } = fetchWithBody(200, () =>
      ++attempt === 1
        ? cutOff()
        : Promise.resolve(JSON.stringify({ success: true, data: { ok: 1 } })),
    );

    const result = await execute(fakeConfig({ fetch, maxRetries: 2 }), {
      method: 'POST',
      path: '/x',
      body: {},
      idempotencyKey: 'key-2',
    });

    expect(result).toEqual({ ok: 1 });
    expect(calls.keys).toEqual(['key-2', 'key-2']);
  });

  it('carries the received status and names it when the body was cut off', async () => {
    const { fetch } = fetchWithBody(201, cutOff);

    const error = await execute(fakeConfig({ fetch, maxRetries: 0 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect((error as GetpayinConnectionError).status).toBe(201);
    expect((error as Error).message).toContain('answered 201 but the body was cut off');
  });

  it('carries the received status when the body stalls past the timeout', async () => {
    const { fetch } = fetchWithBody(200, stalled);

    const error = await execute(fakeConfig({ fetch, timeoutMs: 30, maxRetries: 0 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect((error as GetpayinConnectionError).status).toBe(200);
    expect((error as Error).message).toContain(
      'timed out after 30ms after the server answered 200',
    );
  });

  it('leaves status undefined when no response arrived', async () => {
    const fetch: FetchLike = () => Promise.reject(new TypeError('fetch failed'));

    const error = await execute(fakeConfig({ fetch, maxRetries: 0 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect((error as GetpayinConnectionError).status).toBeUndefined();
    expect((error as Error).message).toBe('Request to /x failed.');
  });

  it('does not say a write may have been applied when a read was cut off', async () => {
    const { fetch } = fetchWithBody(200, cutOff);

    const error = await execute(fakeConfig({ fetch, maxRetries: 0 }), {
      method: 'GET',
      path: '/x',
    }).catch((e: unknown) => e);

    expect((error as Error).message).toBe('Request to /x answered 200 but the body was cut off.');
  });

  it('says a write may have been applied when a write was cut off', async () => {
    const { fetch } = fetchWithBody(200, cutOff);

    const error = await execute(fakeConfig({ fetch, maxRetries: 0 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      'Request to /x answered 200 but the body was cut off, so a write may have been applied.',
    );
  });

  it('never retries an unkeyed write whose body was cut off', async () => {
    const { fetch, calls } = fetchWithBody(200, cutOff);

    const error = await execute(fakeConfig({ fetch, maxRetries: 2 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect(calls.count).toBe(1);
  });
});

/**
 * A custom `fetch` whose body never arrives and never looks at the abort
 * signal, so only the SDK's own race can end the wait.
 */
function deafFetch(): { fetch: FetchLike; calls: { count: number } } {
  const calls = { count: 0 };

  const fetch: FetchLike = async () => {
    calls.count++;

    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: () => new Promise<string>(() => undefined),
    };
  };

  return { fetch, calls };
}

describe('a body read that ignores the abort signal', () => {
  it('still times out', async () => {
    const { fetch, calls } = deafFetch();
    const started = Date.now();

    const error = await execute(fakeConfig({ fetch, timeoutMs: 50, maxRetries: 0 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect((error as Error).message).toContain('timed out after 50ms');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls.count).toBe(1);
  });

  it('ends on a caller abort with the caller-abort error and no retry', async () => {
    const { fetch, calls } = deafFetch();
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 20);

    const error = await execute(fakeConfig({ fetch, timeoutMs: 5_000, maxRetries: 2 }), {
      method: 'GET',
      path: '/x',
      signal: caller.signal,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect((error as Error).message).toContain('failed');
    expect((error as Error).message).not.toContain('timed out');
    expect(calls.count).toBe(1);
  });
});

/**
 * A custom `fetch` that never answers and never looks at the abort signal, so
 * no headers ever arrive and only the SDK's own race can end the wait.
 */
function silentFetch(): { fetch: FetchLike; calls: { count: number } } {
  const calls = { count: 0 };

  const fetch: FetchLike = () => {
    calls.count++;

    return new Promise(() => undefined);
  };

  return { fetch, calls };
}

describe('a caller abort and a fetch that never answers', () => {
  it('carries the status when the caller aborts after the headers arrived, and does not retry a keyed POST', async () => {
    const { fetch, calls } = fetchWithBody(201, stalled);
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 20);

    const error = await execute(fakeConfig({ fetch, timeoutMs: 5_000, maxRetries: 2 }), {
      method: 'POST',
      path: '/x',
      body: {},
      idempotencyKey: 'key-3',
      signal: caller.signal,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect((error as GetpayinConnectionError).status).toBe(201);
    expect((error as Error).message).toBe('Request to /x failed after the server answered 201.');
    expect(calls.count).toBe(1);
  });

  it('still times out when the fetch ignores the signal and never sends headers', async () => {
    const { fetch, calls } = silentFetch();
    const started = Date.now();

    const error = await execute(fakeConfig({ fetch, timeoutMs: 50, maxRetries: 0 }), {
      method: 'POST',
      path: '/x',
      body: {},
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConnectionError);
    expect((error as GetpayinConnectionError).status).toBeUndefined();
    expect((error as Error).message).toContain('timed out after 50ms');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls.count).toBe(1);
  });
});
