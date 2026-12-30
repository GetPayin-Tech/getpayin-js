import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import {
  GetpayinApiError,
  GetpayinChargeAlreadySubmittedError,
  GetpayinChargeUnconfirmedError,
  GetpayinIdempotencyKeyError,
} from '../src/errors';
import { bodyOf, fakeFetch } from './helpers';
import type { FakeResponse } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

const CHARGED = {
  success: true,
  data: {
    invoice_id: 5,
    invoice_number: 'INV-5',
    amount: 24690,
    currency: 'USD',
    paid_status: 'PAID',
  },
};

const CARD = {
  firstName: 'Sam',
  lastName: 'Smith',
  cardNumber: '4111111111111111',
  cardExpiryMonth: '12',
  cardExpiryYear: '2030',
  country: 'EG',
  address: '5 Nile St',
  city: 'Cairo',
};

function setup(
  handler: () => FakeResponse = () => ({ status: 201, json: CHARGED }),
  maxRetries = 2,
) {
  const { fetch, calls } = fakeFetch(handler);
  const getpayin = new GetpayinClient({
    publicToken: 'pub_token',
    hashToken: golden.hashToken,
    fetch,
    maxRetries,
  });

  return { getpayin, calls };
}

describe('vcc.charge', () => {
  it('without items sends the body and signatures it always sent', async () => {
    const testCase = golden.requests.find((c) => c.name === 'vcc.charge in the United States')!;
    const { getpayin, calls } = setup();

    await getpayin.vcc.charge(testCase.sdkInput as never);

    const body = bodyOf(calls[0]!);

    expect(body.signature).toBe(testCase.signature);
    expect(body.signature_v2).toBe(testCase.signature_v2);
    expect(body).not.toHaveProperty('items');
  });

  it('with items sends the list and needs no price, product or currencyId', async () => {
    const { getpayin, calls } = setup();

    await getpayin.vcc.charge({ ...CARD, items: [{ productId: 'p1', quantity: 2 }] });

    const body = bodyOf(calls[0]!);

    expect(body.items).toEqual([{ product_id: 'p1', quantity: 2 }]);
    expect(body).not.toHaveProperty('price');
    expect(body).not.toHaveProperty('currency_id');
  });

  it('with items still accepts a currencyId', async () => {
    const { getpayin, calls } = setup();

    await getpayin.vcc.charge({
      ...CARD,
      currencyId: 1,
      items: [{ productId: 'p1', quantity: 1 }],
    });

    expect(bodyOf(calls[0]!).currency_id).toBe('1');
  });

  it.each(['price', 'product'] as const)('refuses %s next to items', async (field) => {
    const { getpayin, calls } = setup();

    await expect(
      getpayin.vcc.charge({
        ...CARD,
        items: [{ productId: 'p1', quantity: 1 }],
        [field]: 'x',
      } as never),
    ).rejects.toMatchObject({ field });
    expect(calls).toHaveLength(0);
  });

  it.each(['currencyId', 'price', 'product'] as const)(
    'requires %s without items',
    async (field) => {
      const { getpayin, calls } = setup();
      const params = { ...CARD, currencyId: 1, price: 10, product: 'W', [field]: undefined };

      await expect(getpayin.vcc.charge(params as never)).rejects.toMatchObject({ field });
      expect(calls).toHaveLength(0);
    },
  );

  it('retries with the caller key and refuses a reused key with a different request', async () => {
    let attempt = 0;
    const retried = setup(() => {
      attempt++;

      return attempt === 1
        ? { status: 503, json: { success: false } }
        : { status: 201, json: CHARGED };
    });

    await retried.getpayin.vcc.charge(
      { ...CARD, items: [{ productId: 'p1', quantity: 1 }] },
      { idempotencyKey: 'v-1' },
    );
    expect(retried.calls.map((c) => c.headers['Idempotency-Key'])).toEqual(['v-1', 'v-1']);

    const refused = setup(() => ({
      status: 422,
      json: {
        success: false,
        errors: { idempotency_key: ['Already used for a different request.'] },
      },
    }));
    await expect(
      refused.getpayin.vcc.charge(
        { ...CARD, items: [{ productId: 'p1', quantity: 1 }] },
        { idempotencyKey: 'v-1' },
      ),
    ).rejects.toBeInstanceOf(GetpayinIdempotencyKeyError);
  });

  it('does not retry a charge with no key', async () => {
    const { getpayin, calls } = setup(() => ({ status: 503, json: { success: false } }));

    await expect(
      getpayin.vcc.charge({ ...CARD, items: [{ productId: 'p1', quantity: 1 }] }),
    ).rejects.toBeInstanceOf(GetpayinApiError);
    expect(calls).toHaveLength(1);
  });

  it('maps the already-submitted answer, with the server fields list, and never retries it', async () => {
    const message = 'This charge was already submitted with the same idempotency key.';
    const { getpayin, calls } = setup(() => ({
      status: 422,
      json: { success: false, message, fields: [] },
    }));

    const error = await getpayin.vcc
      .charge({ ...CARD, items: [{ productId: 'p1', quantity: 1 }] }, { idempotencyKey: 'v-2' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinChargeAlreadySubmittedError);
    expect(error).toBeInstanceOf(GetpayinApiError);
    expect((error as GetpayinApiError).status).toBe(422);
    expect((error as Error).message).toBe(message);
    expect(calls).toHaveLength(1);
  });

  it('maps charge_unconfirmed to its own error and never retries it, with or without a key', async () => {
    const message = 'The bank did not answer, so the card may have been charged.';
    const body = {
      success: false,
      message,
      fields: [],
      unconfirmed: true,
      code: 'charge_unconfirmed',
    };
    const items = [{ productId: 'p1', quantity: 1 }];

    for (const overrides of [undefined, { idempotencyKey: 'v-3' }]) {
      const { getpayin, calls } = setup(() => ({ status: 422, json: body }));

      const error = await getpayin.vcc
        .charge({ ...CARD, items }, overrides)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
      expect(error).toBeInstanceOf(GetpayinApiError);
      expect(error).not.toBeInstanceOf(GetpayinChargeAlreadySubmittedError);
      expect((error as GetpayinApiError).name).toBe('GetpayinChargeUnconfirmedError');
      expect((error as GetpayinApiError).status).toBe(422);
      expect((error as Error).message).toBe(message);
      expect(calls).toHaveLength(1);
    }
  });

  it('keeps a plain decline a GetpayinApiError', async () => {
    const { getpayin } = setup(() => ({
      status: 422,
      json: { success: false, message: 'Card declined.', fields: [] },
    }));

    const error = await getpayin.vcc
      .charge({ ...CARD, items: [{ productId: 'p1', quantity: 1 }] })
      .catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(GetpayinChargeUnconfirmedError);
    expect((error as GetpayinApiError).name).toBe('GetpayinApiError');
  });
});
