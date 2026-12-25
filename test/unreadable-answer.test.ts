import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import { GetpayinApiError, GetpayinChargeUnconfirmedError } from '../src/errors';
import type { FakeResponse } from './helpers';
import { fakeFetch } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

const BODIES: ReadonlyArray<[string, FakeResponse]> = [
  ['an HTML page', { status: 200, text: '<html>OK</html>' }],
  ['an empty body', { status: 201, text: '' }],
  ['a JSON array', { status: 202, text: '[1]' }],
  ['a JSON string', { status: 200, text: '"done"' }],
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
      '%s throws a typed error that says the outcome is unknown',
      async (_n, call) => {
        const { getpayin, calls } = setup(response);

        const error = await call(getpayin).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(GetpayinApiError);
        expect(error).not.toBeInstanceOf(GetpayinChargeUnconfirmedError);
        expect((error as GetpayinApiError).status).toBe(response.status);
        expect((error as Error).message).toContain('outcome is unknown');
        expect(calls).toHaveLength(1);
      },
    );
  });
});
