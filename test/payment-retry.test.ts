import { describe, expect, it } from 'vitest';
import { GetpayinApiError } from '../src/errors';
import type { FetchLike } from '../src/config';
import {
  CARD_CHARGE,
  INVOICE_CREATE,
  PAYMENT_CHECK_STATUS,
  PAYMENT_REFUND,
  PAYMENT_REVERSE_AUTHORIZATION,
  PAYMENT_SETTLE,
  PAYMENT_VOID,
  RECURRING_CREATE,
  VCC_CHARGE,
} from '../src/internal/fieldOrders';
import { Payments } from '../src/resources/payments';
import { fakeConfig } from './helpers';
import type { CapturedRequest } from './helpers';

const OK = { success: true, data: { invoice_id: 1, paid_status: 'PAID', auth_code: null } };

/** A fetch that answers 502 once, then succeeds, and records every request. */
function flakyOnce(): { fetch: FetchLike; calls: CapturedRequest[] } {
  const calls: CapturedRequest[] = [];

  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const failed = calls.length === 1;

    return {
      status: failed ? 502 : 200,
      ok: !failed,
      headers: { get: (): string | null => null },
      text: async () => JSON.stringify(failed ? { success: false, message: 'Bad gateway' } : OK),
    };
  };

  return { fetch, calls };
}

function client(fetch: FetchLike): { payments: Payments } {
  return { payments: new Payments(fakeConfig({ fetch })) };
}

/**
 * The server ignores `Idempotency-Key` on settle, void and reverse, so a
 * replay after a lost answer could capture twice. The SDK never retries them,
 * and never sends a key it would not honor.
 */
describe('settle, void and reverse are never retried', () => {
  it('settle: one request even when a key is smuggled in', async () => {
    const { fetch, calls } = flakyOnce();

    await expect(
      client(fetch).payments.settle({ invoiceId: 1, amount: '50.00' }, {
        idempotencyKey: 'settle-1',
      } as never),
    ).rejects.toBeInstanceOf(GetpayinApiError);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers['Idempotency-Key']).toBeUndefined();
  });

  it('void: one request even when a key is smuggled in', async () => {
    const { fetch, calls } = flakyOnce();

    await expect(
      client(fetch).payments.void({ invoiceId: 1 }, { idempotencyKey: 'void-1' } as never),
    ).rejects.toBeInstanceOf(GetpayinApiError);

    expect(calls).toHaveLength(1);
  });

  it('reverseAuthorization: one request even when a key is smuggled in', async () => {
    const { fetch, calls } = flakyOnce();

    await expect(
      client(fetch).payments.reverseAuthorization({ invoiceId: 1 }, {
        idempotencyKey: 'rev-1',
      } as never),
    ).rejects.toBeInstanceOf(GetpayinApiError);

    expect(calls).toHaveLength(1);
  });

  it('the overrides type does not accept an idempotency key', () => {
    const { fetch } = flakyOnce();
    const payments = client(fetch).payments;

    const neverCalled = (): void => {
      // @ts-expect-error settle takes no idempotency key
      void payments.settle({ invoiceId: 1, amount: '1.00' }, { idempotencyKey: 'k' });
      // @ts-expect-error void takes no idempotency key
      void payments.void({ invoiceId: 1 }, { idempotencyKey: 'k' });
      // @ts-expect-error reverseAuthorization takes no idempotency key
      void payments.reverseAuthorization({ invoiceId: 1 }, { idempotencyKey: 'k' });
    };

    expect(neverCalled).toBeTypeOf('function');
  });

  it('refund with a key is still retried and sends the key each time', async () => {
    const { fetch, calls } = flakyOnce();

    await client(fetch).payments.refund(
      { invoiceId: 1, amount: '5.00' },
      { idempotencyKey: 'refund-1' },
    );

    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.headers['Idempotency-Key'])).toEqual(['refund-1', 'refund-1']);
  });

  it('checkStatus is retried without a key', async () => {
    const { fetch, calls } = flakyOnce();

    await client(fetch).payments.checkStatus({ invoiceId: 1 });

    expect(calls).toHaveLength(2);
  });
});

describe('the idempotent flag on endpoint specs', () => {
  it('is set exactly on the endpoints that honor the key', () => {
    const honored = [INVOICE_CREATE, VCC_CHARGE, CARD_CHARGE, PAYMENT_REFUND, RECURRING_CREATE];
    const ignored = [PAYMENT_SETTLE, PAYMENT_VOID, PAYMENT_REVERSE_AUTHORIZATION];

    expect(honored.map((spec) => spec.idempotent)).toEqual([true, true, true, true, true]);
    expect(ignored.map((spec) => spec.idempotent)).toEqual([undefined, undefined, undefined]);
    expect(PAYMENT_CHECK_STATUS.idempotent).toBeUndefined();
  });
});
