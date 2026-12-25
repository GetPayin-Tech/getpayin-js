import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import {
  GetpayinApiError,
  GetpayinChargeAlreadySubmittedError,
  GetpayinChargeUnconfirmedError,
  GetpayinOutcomeUnknownError,
} from '../src/errors';
import type { FakeResponse } from './helpers';
import { fakeFetch } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

const BODIES: ReadonlyArray<[string, FakeResponse]> = [
  ['an HTML page', { status: 200, text: '<html>OK</html>' }],
  ['an empty body', { status: 201, text: '' }],
  ['a JSON array', { status: 202, text: '[1]' }],
  ['a JSON string', { status: 200, text: '"done"' }],
  ['an empty object', { status: 200, text: '{}' }],
  ['a success flag and no data', { status: 200, text: '{"success":true}' }],
  ['null data', { status: 201, text: '{"success":true,"data":null}' }],
  ['an empty object on a 202', { status: 202, text: '{}' }],
];

const CARD_CHARGE = {
  cardToken: 'tok_1',
  initiator: 'customer',
  currency: 'USD',
  price: '100.00',
  product: 'Widget',
} as const;

const VCC_CHARGE = {
  firstName: 'Sam',
  lastName: 'Smith',
  cardNumber: '4111111111111111',
  cardExpiryMonth: '12',
  cardExpiryYear: '2030',
  country: 'EG',
  address: '5 Nile St',
  city: 'Cairo',
  items: [{ productId: 'p1', quantity: 1 }],
} as never;

type Call = (client: GetpayinClient) => Promise<unknown>;

const CHARGES: ReadonlyArray<[string, Call]> = [
  ['cards.charge', (c) => c.cards.charge(CARD_CHARGE, { idempotencyKey: 'k-1' })],
  [
    'cards.completeAuthentication',
    (c) =>
      c.cards.completeAuthentication({
        cardToken: 't',
        invoiceId: 1,
        authenticationTransactionId: 'x',
      }),
  ],
  ['vcc.charge', (c) => c.vcc.charge(VCC_CHARGE, { idempotencyKey: 'k-2' })],
];

const ACTIONS: ReadonlyArray<[string, Call]> = [
  ['payments.settle', (c) => c.payments.settle({ invoiceId: 7, amount: '5.00' })],
  ['payments.void', (c) => c.payments.void({ invoiceId: 7 })],
  ['payments.reverseAuthorization', (c) => c.payments.reverseAuthorization({ invoiceId: 7 })],
  ['payments.refund', (c) => c.payments.refund({ invoiceId: 7, amount: '5.00' })],
  [
    'payments.refund with a key',
    (c) => c.payments.refund({ invoiceId: 7, amount: '5.00' }, { idempotencyKey: 'k-3' }),
  ],
];

const READS: ReadonlyArray<[string, Call]> = [
  ['payments.checkStatus', (c) => c.payments.checkStatus({ invoiceId: 7 })],
  ['products.list', (c) => c.products.list()],
  ['products.retrieve', (c) => c.products.retrieve('p1')],
  ['recurring.status', (c) => c.recurring.status('M1')],
];

function setup(response: FakeResponse) {
  const { fetch, calls } = fakeFetch(() => response);
  const getpayin = new GetpayinClient({
    publicToken: 'pub_token',
    hashToken: golden.hashToken,
    fetch,
    maxRetries: 2,
  });

  return { getpayin, calls };
}

describe('a 2xx answer that is not a JSON object', () => {
  describe.each(BODIES)('with %s', (_name, response) => {
    it.each(CHARGES)(
      '%s throws GetpayinChargeUnconfirmedError with the real status',
      async (_n, call) => {
        const { getpayin, calls } = setup(response);

        const error = await call(getpayin).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
        expect((error as GetpayinApiError).status).toBe(response.status);
        expect((error as Error).message).toContain('outcome of the charge is unknown');
        expect((error as Error).message).toContain('may have gone through');
        expect(calls).toHaveLength(1);
      },
    );

    it.each(ACTIONS)(
      '%s throws GetpayinOutcomeUnknownError with the real status',
      async (_n, call) => {
        const { getpayin, calls } = setup(response);

        const error = await call(getpayin).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(GetpayinOutcomeUnknownError);
        expect((error as Error).name).toBe('GetpayinOutcomeUnknownError');
        expect(error).not.toBeInstanceOf(GetpayinChargeUnconfirmedError);
        expect((error as GetpayinApiError).status).toBe(response.status);
        expect((error as Error).message).toContain('outcome is unknown');
        expect(calls).toHaveLength(1);
      },
    );

    it.each(READS)('%s throws a plain GetpayinApiError with the real status', async (_n, call) => {
      const { getpayin, calls } = setup(response);

      const error = await call(getpayin).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinApiError);
      expect(error).not.toBeInstanceOf(GetpayinOutcomeUnknownError);
      expect((error as GetpayinApiError).status).toBe(response.status);
      expect(calls).toHaveLength(1);
    });
  });
});

describe('the unknown-outcome family', () => {
  it('has the charge errors under GetpayinOutcomeUnknownError under GetpayinApiError', () => {
    const params = { status: 422 };

    for (const error of [
      new GetpayinChargeUnconfirmedError('x', params),
      new GetpayinChargeAlreadySubmittedError('x', params),
      new GetpayinOutcomeUnknownError('x', params),
    ]) {
      expect(error).toBeInstanceOf(GetpayinOutcomeUnknownError);
      expect(error).toBeInstanceOf(GetpayinApiError);
    }
  });

  it('keeps a 422 unconfirmed answer a GetpayinChargeUnconfirmedError and never retries it', async () => {
    const { getpayin, calls } = setup({
      status: 422,
      text: JSON.stringify({ success: false, message: 'Unconfirmed.', unconfirmed: true }),
    });

    const error = await getpayin.vcc
      .charge(VCC_CHARGE, { idempotencyKey: 'k-4' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
    expect(error).toBeInstanceOf(GetpayinOutcomeUnknownError);
    expect(calls).toHaveLength(1);
  });

  it('never retries an unknown-outcome answer on a 5xx-free keyed charge', async () => {
    const { getpayin, calls } = setup({ status: 200, text: '{}' });

    await getpayin.cards.charge(CARD_CHARGE, { idempotencyKey: 'k-5' }).catch(() => undefined);

    expect(calls).toHaveLength(1);
  });

  it('throws GetpayinChargeUnconfirmedError for a 202 that is not requires_authentication', async () => {
    const { getpayin, calls } = setup({
      status: 202,
      text: '{"success":false,"message":"The charge did not complete."}',
    });

    const error = await getpayin.cards
      .charge(CARD_CHARGE, { idempotencyKey: 'k-6' })
      .catch((e) => e);

    expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
    expect((error as GetpayinApiError).status).toBe(202);
    expect(calls).toHaveLength(1);
  });

  it('still returns a genuine 202 requires_authentication answer as a result', async () => {
    const { getpayin } = setup({
      status: 202,
      json: {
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
      },
    });

    const result = await getpayin.cards.charge(CARD_CHARGE);

    expect(result).toMatchObject({ requiresAuthentication: true, invoiceId: 12 });
  });
});

describe('a 2xx answer with a list under data', () => {
  const response = { status: 200, text: '{"success":true,"data":[1]}' };

  it.each(CHARGES)('%s throws GetpayinChargeUnconfirmedError', async (_n, call) => {
    const { getpayin } = setup(response);

    const error = await call(getpayin).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
    expect((error as GetpayinApiError).status).toBe(200);
  });

  it('payments.checkStatus throws a plain GetpayinApiError', async () => {
    const { getpayin } = setup(response);

    const error = await getpayin.payments.checkStatus({ invoiceId: 7 }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error).not.toBeInstanceOf(GetpayinOutcomeUnknownError);
    expect((error as GetpayinApiError).status).toBe(200);
  });

  it.each(ACTIONS)('%s throws GetpayinOutcomeUnknownError', async (_n, call) => {
    const { getpayin } = setup(response);

    const error = await call(getpayin).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinOutcomeUnknownError);
    expect((error as GetpayinApiError).status).toBe(200);
  });
});

describe('a list read answered 2xx without a list and a meta object', () => {
  const LISTS: ReadonlyArray<[string, Call]> = [
    ['products.list', (c) => c.products.list()],
    ['customers.list', (c) => c.customers.list()],
  ];
  const BAD_LISTS: ReadonlyArray<[string, string]> = [
    ['an object under data', '{"success":true,"data":{"id":1},"meta":{"total":1}}'],
    ['no meta', '{"success":true,"data":[]}'],
    ['a list as meta', '{"success":true,"data":[],"meta":[1]}'],
    ['null meta', '{"success":true,"data":[],"meta":null}'],
  ];

  describe.each(BAD_LISTS)('with %s', (_name, text) => {
    it.each(LISTS)('%s throws a plain GetpayinApiError with the real status', async (_n, call) => {
      const { getpayin, calls } = setup({ status: 200, text });

      const error = await call(getpayin).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinApiError);
      expect(error).not.toBeInstanceOf(TypeError);
      expect(error).not.toBeInstanceOf(GetpayinOutcomeUnknownError);
      expect((error as GetpayinApiError).status).toBe(200);
      expect(calls).toHaveLength(1);
    });
  });

  it.each(LISTS)('%s still reads a list with its meta', async (_n, call) => {
    const { getpayin } = setup({
      status: 200,
      text: '{"success":true,"data":[],"meta":{"current_page":1,"last_page":1,"per_page":15,"total":0}}',
    });

    await expect(call(getpayin)).resolves.toMatchObject({ data: [], meta: { total: 0 } });
  });
});
