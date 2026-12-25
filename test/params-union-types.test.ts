import { describe, expect, expectTypeOf, it } from 'vitest';
import type { GetpayinClient } from '../src/client';
import type {
  ChargeTokenAuthenticationRequired,
  ChargeTokenParams,
  ChargeTokenResult,
  ChargeWithoutAuthentication,
  CreateInvoiceParams,
  CreateInvoiceResult,
} from '../src/types';

/**
 * Compile-time tests for values held in variables typed with the exported
 * union params. `tsc --noEmit` covers `test/`, so a `@ts-expect-error` that
 * stops erroring fails the build. The functions are never called: only their
 * types matter.
 */
async function chargeHeldAsUnion(client: GetpayinClient, params: ChargeTokenParams): Promise<void> {
  const result = await client.cards.charge(params);

  expectTypeOf(result).toEqualTypeOf<ChargeTokenResult | ChargeTokenAuthenticationRequired>();

  // @ts-expect-error invoiceNumber is not on ChargeTokenAuthenticationRequired
  void result.invoiceNumber;

  if (!result.requiresAuthentication) {
    expectTypeOf(result).toEqualTypeOf<ChargeTokenResult>();
    expectTypeOf(result.invoiceNumber).toBeString();
  }
}

async function chargeHeldWithoutAuthentication(
  client: GetpayinClient,
  params: ChargeTokenParams & ChargeWithoutAuthentication,
): Promise<void> {
  const result = await client.cards.charge(params);

  expectTypeOf(result).toEqualTypeOf<ChargeTokenResult>();
  expectTypeOf(result.invoiceNumber).toBeString();
}

async function chargeLiteral(client: GetpayinClient): Promise<void> {
  const result = await client.cards.charge({
    cardToken: 'CRD-1',
    initiator: 'customer',
    currency: 'USD',
    price: '10.00',
    product: 'Order',
  });

  expectTypeOf(result).toEqualTypeOf<ChargeTokenResult>();
}

async function createHeldAsUnion(
  client: GetpayinClient,
  params: CreateInvoiceParams,
): Promise<void> {
  const result = await client.invoices.create(params);

  expectTypeOf(result).toEqualTypeOf<CreateInvoiceResult>();
}

function optionalCustomerId(id: string | undefined): void {
  const payer = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' };
  const order = { orderTitle: 'Order', orderAmount: '10.00', currency: 'USD' } as const;

  // @ts-expect-error a string-or-undefined customerId without the payer fields satisfies neither variant
  const direct: CreateInvoiceParams = { customerId: id, ...order };

  const spread: CreateInvoiceParams = { ...(id ? { customerId: id } : payer), ...order };

  void direct;
  void spread;
}

function optionalItems(items: Array<{ productId: string; quantity: number }> | undefined): void {
  const payer = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' };
  const order = { orderTitle: 'Order', orderAmount: '10.00', currency: 'USD' } as const;

  // @ts-expect-error a possibly undefined items satisfies neither charge variant
  const direct: CreateInvoiceParams = { ...payer, items, ...order };

  const spread: CreateInvoiceParams = { ...payer, ...(items ? { items } : order) };

  void direct;
  void spread;
}

describe('union params held in variables', () => {
  it('types the helpers above at compile time', () => {
    expect([
      chargeHeldAsUnion,
      chargeHeldWithoutAuthentication,
      chargeLiteral,
      createHeldAsUnion,
      optionalCustomerId,
      optionalItems,
    ]).toHaveLength(6);
  });
});
