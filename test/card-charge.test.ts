import { describe, expect, expectTypeOf, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import {
  GetpayinApiError,
  GetpayinChargeAlreadySubmittedError,
  GetpayinChargeUnconfirmedError,
  GetpayinIdempotencyKeyError,
} from '../src/errors';
import type { FakeResponse } from './helpers';
import { bodyOf, fakeFetch } from './helpers';
import type { ChargeTokenAuthenticationRequired, ChargeTokenResult } from '../src/types';
import golden from './fixtures/golden-signatures-v2.json';

const PAID = {
  success: true,
  data: {
    invoice_id: 11,
    invoice_number: 'INV-11',
    amount: 100,
    currency: 'USD',
    paid_status: 'PAID',
    card_token: 'tok_1',
  },
};

const CHALLENGE = {
  success: false,
  status: 'requires_authentication',
  message: 'The issuer needs the payer to authenticate.',
  data: {
    invoice_id: 12,
    card_token: 'tok_1',
    step_up_url: 'https://issuer.example/stepup',
    access_token: 'jwt.value',
    authentication_transaction_id: 'txn_8841',
  },
};

const BASE = {
  cardToken: 'tok_1',
  initiator: 'customer',
  currency: 'USD',
  price: '100.00',
  product: 'Widget',
} as const;

function setup(handler: () => FakeResponse, maxRetries = 2) {
  const { fetch, calls } = fakeFetch(handler);
  const getpayin = new GetpayinClient({
    publicToken: 'pub_token',
    hashToken: golden.hashToken,
    fetch,
    maxRetries,
  });

  return { getpayin, calls };
}

describe('cards.charge without the new fields', () => {
  it('sends the body and signature it always sent and returns a paid result', async () => {
    const { getpayin, calls } = setup(() => ({ status: 201, json: PAID }));

    const result = await getpayin.cards.charge({
      ...BASE,
      firstName: 'A',
      lastName: 'B',
      country: 'EG',
      address: 'a',
      city: 'c',
    });

    expect(Object.keys(bodyOf(calls[0]!)).sort()).toEqual(
      [
        'address',
        'card_token',
        'city',
        'country',
        'currency',
        'first_name',
        'initiator',
        'last_name',
        'price',
        'product',
        'signature',
        'signature_v2',
        'token',
      ].sort(),
    );
    expect(result.requiresAuthentication).toBe(false);
    expectTypeOf(result).toEqualTypeOf<ChargeTokenResult>();
  });

  it('needs no name or address now', async () => {
    const { getpayin, calls } = setup(() => ({ status: 201, json: PAID }));

    await getpayin.cards.charge({ ...BASE });

    expect(bodyOf(calls[0]!)).not.toHaveProperty('first_name');
    expect(bodyOf(calls[0]!)).not.toHaveProperty('country');
  });
});

describe('cards.charge asking for 3-D Secure', () => {
  const auth = {
    authenticationReferenceId: 'ref_9f2c',
    authenticationReturnUrl: 'https://shop.example.com/3ds/return',
  };

  it('returns the challenge as a result, not an error, on a 202', async () => {
    const { getpayin, calls } = setup(() => ({ status: 202, json: CHALLENGE }));

    const result = await getpayin.cards.charge({
      ...BASE,
      ...auth,
      authenticationChallenge: 'mandate',
    });

    expect(result).toEqual({
      requiresAuthentication: true,
      invoiceId: 12,
      cardToken: 'tok_1',
      stepUpUrl: 'https://issuer.example/stepup',
      accessToken: 'jwt.value',
      authenticationTransactionId: 'txn_8841',
      message: 'The issuer needs the payer to authenticate.',
    });
    expectTypeOf(result).toEqualTypeOf<ChargeTokenResult | ChargeTokenAuthenticationRequired>();
    expect(calls).toHaveLength(1);
    expect(bodyOf(calls[0]!)).toMatchObject({
      authentication_reference_id: 'ref_9f2c',
      authentication_return_url: 'https://shop.example.com/3ds/return',
      authentication_challenge: 'mandate',
    });
  });

  it('returns the paid result when the issuer did not challenge', async () => {
    const { getpayin } = setup(() => ({ status: 201, json: PAID }));

    const result = await getpayin.cards.charge({ ...BASE, ...auth });

    expect(result.requiresAuthentication).toBe(false);
  });

  it('is not retried after a 202 and never replays a charge without a key', async () => {
    const { getpayin, calls } = setup(() => ({ status: 202, json: CHALLENGE }), 2);

    await getpayin.cards.charge({ ...BASE, ...auth });

    expect(calls).toHaveLength(1);
  });

  it.each([
    [
      'a return url without a reference id',
      { authenticationReturnUrl: 'https://x.example/r' },
      'authenticationReferenceId',
    ],
    [
      'a reference id without a return url',
      { authenticationReferenceId: 'ref' },
      'authenticationReturnUrl',
    ],
  ])('refuses %s and points at setup', async (_label, fields, field) => {
    const { getpayin, calls } = setup(() => ({ json: {} }));

    const error = await getpayin.cards
      .charge({ ...BASE, ...fields } as never)
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ field });
    expect((error as Error).message).toContain('cards.setupAuthentication');
    expect(calls).toHaveLength(0);
  });

  it('refuses an unknown challenge preference', async () => {
    const { getpayin } = setup(() => ({ json: {} }));

    await expect(
      getpayin.cards.charge({ ...BASE, ...auth, authenticationChallenge: 'always' } as never),
    ).rejects.toMatchObject({ field: 'authenticationChallenge' });
  });

  it('throws a 202 that names no step as an unconfirmed charge', async () => {
    const { getpayin } = setup(() => ({
      status: 202,
      json: { success: false, message: 'Something else.' },
    }));

    const error = await getpayin.cards.charge({ ...BASE, ...auth }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
    expect(error).toMatchObject({ status: 202 });
    expect((error as Error).message).toContain('answered 202 without asking for authentication');
  });

  it.each([
    ['null', { ...CHALLENGE, data: null }],
    ['a string', { ...CHALLENGE, data: 'x' }],
    ['a list', { ...CHALLENGE, data: [CHALLENGE.data] }],
    ['missing', { success: false, status: 'requires_authentication' }],
    ['empty', { ...CHALLENGE, data: {} }],
    [
      'without a step_up_url',
      { ...CHALLENGE, data: { ...CHALLENGE.data, step_up_url: undefined } },
    ],
    ['with a null access_token', { ...CHALLENGE, data: { ...CHALLENGE.data, access_token: null } }],
    ['with an object card_token', { ...CHALLENGE, data: { ...CHALLENGE.data, card_token: {} } }],
  ])('throws a 202 step whose data is %s as an unconfirmed charge', async (_label, json) => {
    const { getpayin, calls } = setup(() => ({ status: 202, json }));

    const error = await getpayin.cards
      .charge({ ...BASE, ...auth }, { idempotencyKey: 'k-1' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
    expect(error).toMatchObject({ status: 202 });
    expect((error as Error).message).toContain(
      'answered 202 asking for authentication without a valid authentication step',
    );
    expect(calls).toHaveLength(1);
  });
});

describe('cards.charge takes the authentication step only from the 202 the server sends', () => {
  const auth = {
    authenticationReferenceId: 'ref_9f2c',
    authenticationReturnUrl: 'https://shop.example.com/3ds/return',
  };

  it('returns the real 202 step', async () => {
    const { getpayin } = setup(() => ({ status: 202, json: CHALLENGE }));

    const result = await getpayin.cards.charge({ ...BASE, ...auth });

    expect(result).toMatchObject({ requiresAuthentication: true, invoiceId: 12 });
  });

  it.each([
    ['a 202 with success true', 202, { ...CHALLENGE, success: true }],
    ['a 202 without success', 202, { status: CHALLENGE.status, data: CHALLENGE.data }],
    ['a 202 with success "0"', 202, { ...CHALLENGE, success: '0' }],
    ['a 201 paid body', 201, { ...PAID, status: 'requires_authentication' }],
    ['a 200 paid body', 200, { ...PAID, status: 'requires_authentication' }],
    ['a 200 with the step and success true', 200, { ...CHALLENGE, success: true }],
    ['a 201 with the step and success false', 201, CHALLENGE],
  ])('throws %s as an unconfirmed charge with the real status', async (_label, status, json) => {
    const { getpayin, calls } = setup(() => ({ status, json }));

    const error = await getpayin.cards
      .charge({ ...BASE, ...auth }, { idempotencyKey: 'k-1' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
    expect(error).toMatchObject({ status });
    expect(calls).toHaveLength(1);
  });

  it('says a paid-looking 201 asked for authentication without a valid step', async () => {
    const { getpayin } = setup(() => ({
      status: 201,
      json: { ...PAID, status: 'requires_authentication' },
    }));

    const error = await getpayin.cards.charge({ ...BASE, ...auth }).catch((e: unknown) => e);

    expect((error as Error).message).toContain(
      'answered 201 asking for authentication without a valid authentication step',
    );
  });
});

describe('cards.charge failures', () => {
  it('throws GetpayinApiError for a declined charge with the reason and no invoice id', async () => {
    const { getpayin } = setup(() => ({
      status: 422,
      json: { success: false, message: 'Card declined by the issuer.', reason_code: 'DECLINED' },
    }));

    const error = await getpayin.cards.charge({ ...BASE }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect((error as GetpayinApiError).status).toBe(422);
    expect((error as Error).message).toBe('Card declined by the issuer.');
    expect((error as GetpayinApiError).raw).toMatchObject({ reason_code: 'DECLINED' });
    expect(JSON.stringify((error as GetpayinApiError).raw)).not.toContain('invoice_id');
  });

  it('maps a reused key with a different request to GetpayinIdempotencyKeyError', async () => {
    const { getpayin } = setup(() => ({
      status: 422,
      json: {
        success: false,
        errors: {
          idempotency_key: ['This Idempotency-Key was already used for a different request.'],
        },
      },
    }));

    await expect(
      getpayin.cards.charge({ ...BASE }, { idempotencyKey: 'k' }),
    ).rejects.toBeInstanceOf(GetpayinIdempotencyKeyError);
  });

  it('maps the already-submitted answer to GetpayinChargeAlreadySubmittedError and never retries it', async () => {
    const message = 'This charge was already submitted with the same idempotency key.';
    const { getpayin, calls } = setup(() => ({ status: 422, json: { success: false, message } }));

    const error = await getpayin.cards
      .charge({ ...BASE }, { idempotencyKey: 'k' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinChargeAlreadySubmittedError);
    expect(error).toBeInstanceOf(GetpayinApiError);
    expect((error as GetpayinApiError).name).toBe('GetpayinChargeAlreadySubmittedError');
    expect((error as GetpayinApiError).status).toBe(422);
    expect((error as Error).message).toBe(message);
    expect(calls).toHaveLength(1);
  });

  it('keeps a decline that has field errors a plain GetpayinApiError', async () => {
    const { getpayin } = setup(() => ({
      status: 422,
      json: {
        success: false,
        message: 'This charge was already submitted with the same idempotency key.',
        errors: { card_token: ['Invalid.'] },
      },
    }));

    const error = await getpayin.cards
      .charge({ ...BASE }, { idempotencyKey: 'k' })
      .catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(GetpayinChargeAlreadySubmittedError);
    expect(error).toBeInstanceOf(GetpayinApiError);
  });

  it('reuses the caller key when it retries after a 5xx', async () => {
    let attempt = 0;
    const { getpayin, calls } = setup(() => {
      attempt++;

      return attempt === 1
        ? { status: 503, json: { success: false } }
        : { status: 201, json: PAID };
    });

    await getpayin.cards.charge({ ...BASE }, { idempotencyKey: 'charge-1' });

    expect(calls.map((c) => c.headers['Idempotency-Key'])).toEqual(['charge-1', 'charge-1']);
  });

  it('does not retry a charge that has no key', async () => {
    const { getpayin, calls } = setup(() => ({ status: 503, json: { success: false } }));

    await expect(getpayin.cards.charge({ ...BASE })).rejects.toBeInstanceOf(GetpayinApiError);
    expect(calls).toHaveLength(1);
  });
});

describe('cards.charge with items and device fields', () => {
  it('refuses price and product next to items, and needs them without', async () => {
    const { getpayin } = setup(() => ({ json: {} }));
    const items = [{ productId: 'p1', quantity: 1 }];

    await expect(
      getpayin.cards.charge({ cardToken: 't', initiator: 'merchant', items, price: 5 } as never),
    ).rejects.toMatchObject({ field: 'price' });
    await expect(
      getpayin.cards.charge({
        cardToken: 't',
        initiator: 'merchant',
        items,
        product: 'x',
      } as never),
    ).rejects.toMatchObject({ field: 'product' });
    await expect(
      getpayin.cards.charge({ cardToken: 't', initiator: 'merchant', currency: 'USD' } as never),
    ).rejects.toMatchObject({ field: 'price' });
  });

  it('sends items with no price, product or currency', async () => {
    const { getpayin, calls } = setup(() => ({ status: 201, json: PAID }));

    await getpayin.cards.charge({
      cardToken: 't',
      initiator: 'merchant',
      items: [{ productId: 'p1', quantity: 3 }],
    });

    const body = bodyOf(calls[0]!);

    expect(body.items).toEqual([{ product_id: 'p1', quantity: 3 }]);
    expect(body).not.toHaveProperty('price');
    expect(body).not.toHaveProperty('currency');
  });

  it.each(['12', '12345', 'abcd', '12 3'])('refuses cvv %j without repeating it', async (cvv) => {
    const { getpayin } = setup(() => ({ json: {} }));

    const error = await getpayin.cards.charge({ ...BASE, cvv }).catch((e: unknown) => e);

    expect(error).toMatchObject({ field: 'cvv' });
    expect((error as Error).message).not.toContain(cvv);
  });
});

describe('cards.setupAuthentication and cards.completeAuthentication', () => {
  it('maps the setup answer', async () => {
    const { getpayin, calls } = setup(() => ({
      json: {
        success: true,
        data: {
          card_token: 'tok_1',
          reference_id: 'ref_9f2c',
          access_token: 'jwt',
          device_data_collection_url: 'https://issuer.example/ddc',
        },
      },
    }));

    expect(
      await getpayin.cards.setupAuthentication({ cardToken: 'tok_1', reference: 'order-1' }),
    ).toEqual({
      cardToken: 'tok_1',
      referenceId: 'ref_9f2c',
      accessToken: 'jwt',
      deviceDataCollectionUrl: 'https://issuer.example/ddc',
    });
    expect(calls[0]!.url).toBe(
      'https://pay.getpayin.com/api/v2/integration/tokens/authentication/setup',
    );
    expect(bodyOf(calls[0]!)).toMatchObject({ card_token: 'tok_1', reference: 'order-1' });
  });

  it('completes the charge and returns the paid result', async () => {
    const { getpayin, calls } = setup(() => ({ json: PAID }));

    const result = await getpayin.cards.completeAuthentication({
      cardToken: 'tok_1',
      invoiceId: 12,
      authenticationTransactionId: 'txn_8841',
    });

    expect(result).toMatchObject({
      requiresAuthentication: false,
      invoiceId: 11,
      paidStatus: 'PAID',
    });
    expect(calls[0]!.url).toBe(
      'https://pay.getpayin.com/api/v2/integration/tokens/authentication/complete',
    );
    expect(bodyOf(calls[0]!)).toMatchObject({
      card_token: 'tok_1',
      invoice_id: '12',
      authentication_transaction_id: 'txn_8841',
    });
  });

  it('throws a failed authentication as GetpayinApiError 422 and never retries it', async () => {
    const { getpayin, calls } = setup(() => ({
      status: 422,
      json: { success: false, message: 'Authentication failed.', reason_code: 'AUTH_FAILED' },
    }));

    const error = await getpayin.cards
      .completeAuthentication({ cardToken: 't', invoiceId: 1, authenticationTransactionId: 'x' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect((error as GetpayinApiError).status).toBe(422);
    expect(calls).toHaveLength(1);
  });

  it('does not retry a completion after a 5xx', async () => {
    const { getpayin, calls } = setup(() => ({ status: 503, json: { success: false } }));

    await expect(
      getpayin.cards.completeAuthentication({
        cardToken: 't',
        invoiceId: 1,
        authenticationTransactionId: 'x',
      }),
    ).rejects.toBeInstanceOf(GetpayinApiError);
    expect(calls).toHaveLength(1);
  });
});

describe('card calls that honor no idempotency key', () => {
  const keyed = { idempotencyKey: 'k-1' } as never;
  const unkeyed: ReadonlyArray<[string, (client: GetpayinClient) => Promise<unknown>]> = [
    ['revoke', (c) => c.cards.revoke({ cardToken: 'tok_1' }, keyed)],
    [
      'setupAuthentication',
      (c) => c.cards.setupAuthentication({ cardToken: 'tok_1', reference: 'order-1' }, keyed),
    ],
    [
      'createTokenization',
      (c) => c.cards.createTokenization({ firstName: 'A', lastName: 'B' }, keyed),
    ],
    [
      'completeAuthentication',
      (c) =>
        c.cards.completeAuthentication(
          { cardToken: 'tok_1', invoiceId: 1, authenticationTransactionId: 'txn_1' },
          keyed,
        ),
    ],
  ];

  it.each(unkeyed)('%s sends no key and makes one request after a 502', async (_name, call) => {
    const { getpayin, calls } = setup(() => ({ status: 502, json: { success: false } }));

    await expect(call(getpayin)).rejects.toBeInstanceOf(GetpayinApiError);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers['Idempotency-Key']).toBeUndefined();
  });
});
