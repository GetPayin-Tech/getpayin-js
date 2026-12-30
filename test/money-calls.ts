import { GetpayinClient } from '../src/client';
import type { FakeResponse } from './helpers';
import { fakeFetch } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

export const CARD_CHARGE = {
  cardToken: 'tok_1',
  initiator: 'customer',
  currency: 'USD',
  price: '100.00',
  product: 'Widget',
} as const;

export const VCC_CHARGE = {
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

export type Call = (client: GetpayinClient) => Promise<unknown>;

export const CHARGES: ReadonlyArray<[string, Call]> = [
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

export const ACTIONS: ReadonlyArray<[string, Call]> = [
  ['payments.settle', (c) => c.payments.settle({ invoiceId: 7, amount: '5.00' })],
  ['payments.void', (c) => c.payments.void({ invoiceId: 7 })],
  ['payments.reverseAuthorization', (c) => c.payments.reverseAuthorization({ invoiceId: 7 })],
  ['payments.refund', (c) => c.payments.refund({ invoiceId: 7, amount: '5.00' })],
];

export function setup(response: FakeResponse) {
  const { fetch, calls } = fakeFetch(() => response);
  const getpayin = new GetpayinClient({
    publicToken: 'pub_token',
    hashToken: golden.hashToken,
    fetch,
    maxRetries: 2,
  });

  return { getpayin, calls };
}
