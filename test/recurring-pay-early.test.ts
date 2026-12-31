import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import { GetpayinApiError, GetpayinValidationError } from '../src/errors';
import { bodyOf, fakeFetch } from './helpers';
import type { FakeResponse } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

const ANSWER = {
  success: true,
  data: {
    checkout_url: 'https://pay/checkout',
    mandate_id: 'M1',
    invoice_id: 90,
    intent: 'remaining',
    amount: 45000,
    currency: 'EGP',
    cycle: 4,
    expires_at: '2026-12-25T11:00:00Z',
  },
};

function setup(response: FakeResponse = { json: ANSWER }, maxRetries = 2) {
  const { fetch, calls } = fakeFetch(() => response);
  const getpayin = new GetpayinClient({
    publicToken: 'pub_token',
    hashToken: golden.hashToken,
    fetch,
    maxRetries,
  });

  return { getpayin, calls };
}

describe('recurring.payEarly', () => {
  it('signs only the mandate and sends the intent beside the signature', async () => {
    const { getpayin, calls } = setup();
    const expected = golden.mandates.find((m) => m.action === 'pay-early')!;

    const result = await getpayin.recurring.payEarly(expected.mandate, 'remaining');

    const body = bodyOf(calls[0]!);

    expect(calls[0]!.url).toBe(
      `https://pay.getpayin.com/api/v2/integration/recurring/${expected.mandate}/pay-early`,
    );
    expect(body).toEqual({
      token: 'pub_token',
      intent: 'remaining',
      signature: expected.signature,
      signature_v2: expected.signature_v2,
    });
    expect(result).toEqual({
      checkoutUrl: 'https://pay/checkout',
      mandateId: 'M1',
      invoiceId: 90,
      intent: 'remaining',
      amount: 45000,
      currency: 'EGP',
      cycle: 4,
      expiresAt: '2026-12-25T11:00:00Z',
    });
  });

  it('signs the same for either intent, because the intent is not signed', async () => {
    const first = setup();
    const second = setup();

    await first.getpayin.recurring.payEarly('M1', 'next');
    await second.getpayin.recurring.payEarly('M1', 'remaining');

    expect(bodyOf(first.calls[0]!).signature_v2).toBe(bodyOf(second.calls[0]!).signature_v2);
  });

  it('refuses an unknown intent before sending', async () => {
    const { getpayin, calls } = setup();

    await expect(getpayin.recurring.payEarly('M1', 'all' as never)).rejects.toMatchObject({
      field: 'intent',
    });
    expect(calls).toHaveLength(0);
  });

  it.each([403, 422])(
    'throws GetpayinApiError on %s with the message and does not retry',
    async (status) => {
      const { getpayin, calls } = setup({
        status,
        json: { success: false, data: { message: 'Not available.' } },
      });

      const error = await getpayin.recurring.payEarly('M1', 'next').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinApiError);
      expect((error as GetpayinApiError).status).toBe(status);
      expect((error as Error).message).toBe('Not available.');
      expect(calls).toHaveLength(1);
    },
  );

  it('does not retry after a 5xx', async () => {
    const { getpayin, calls } = setup({ status: 503, json: { success: false } });

    await expect(getpayin.recurring.payEarly('M1', 'next')).rejects.toBeInstanceOf(
      GetpayinApiError,
    );
    expect(calls).toHaveLength(1);
  });
});

describe('recurring mandate ids', () => {
  it.each(['', '   ', 5, null])('refuses the mandate id %j before sending', async (id) => {
    const { getpayin, calls } = setup();

    await expect(getpayin.recurring.status(id as never)).rejects.toBeInstanceOf(
      GetpayinValidationError,
    );
    await expect(getpayin.recurring.cancel(id as never)).rejects.toBeInstanceOf(
      GetpayinValidationError,
    );
    expect(calls).toHaveLength(0);
  });

  it.each(['.', '..'])('refuses the mandate id %j before sending', async (id) => {
    const { getpayin, calls } = setup();

    await expect(getpayin.recurring.status(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    await expect(getpayin.recurring.payEarly(id, 'next')).rejects.toBeInstanceOf(
      GetpayinValidationError,
    );
    await expect(getpayin.recurring.cancel(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    await expect(getpayin.recurring.pause(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    await expect(getpayin.recurring.resume(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    expect(calls).toHaveLength(0);
  });
});
