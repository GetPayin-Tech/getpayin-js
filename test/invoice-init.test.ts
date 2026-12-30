import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import { GetpayinValidationError } from '../src/errors';
import { bodyOf, fakeFetch } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

const CHECKOUT = {
  success: true,
  data: { checkout_url: 'https://pay/c', invoice_id: 7, expires_at: '2026-12-25T10:00:00Z' },
};

function setup(json: unknown = CHECKOUT) {
  const { fetch, calls } = fakeFetch(() => ({ json }));
  const getpayin = new GetpayinClient({
    publicToken: 'pub_token',
    hashToken: golden.hashToken,
    fetch,
    maxRetries: 0,
  });

  return { getpayin, calls };
}

const PAYER = { firstName: 'John', lastName: 'Doe', email: 'john@example.com' };
const ORDER = { orderTitle: 'Gold Plan', orderAmount: 250, currency: 'USD' };

describe('invoices.create without the new fields', () => {
  it('sends exactly the body and signatures it always sent', async () => {
    const { getpayin, calls } = setup();

    await getpayin.invoices.create({ ...PAYER, ...ORDER });

    const body = bodyOf(calls[0]!);

    expect(Object.keys(body).sort()).toEqual(
      [
        'currency',
        'email',
        'first_name',
        'last_name',
        'order_amount',
        'order_title',
        'signature',
        'signature_v2',
        'token',
      ].sort(),
    );
    expect(body).not.toHaveProperty('customer_id');
    expect(body).not.toHaveProperty('items');
  });

  it('keeps the signatures of the golden init without customer_id or items', async () => {
    const testCase = golden.requests.find(
      (c) => c.name === 'init with every field and the unsigned extras',
    )!;
    const { getpayin, calls } = setup();

    await getpayin.invoices.create(testCase.sdkInput as never);

    const body = bodyOf(calls[0]!);

    expect(body.signature).toBe(testCase.signature);
    expect(body.signature_v2).toBe(testCase.signature_v2);
  });
});

describe('invoices.create with a customer', () => {
  it('needs no payer fields and sends customer_id', async () => {
    const { getpayin, calls } = setup();

    await getpayin.invoices.create({ customerId: '8a2b4c6d8e0f1', ...ORDER });

    expect(bodyOf(calls[0]!).customer_id).toBe('8a2b4c6d8e0f1');
  });

  it.each(['firstName', 'lastName', 'email'] as const)(
    'still requires %s when there is no customerId',
    async (field) => {
      const { getpayin, calls } = setup();
      const params = { ...PAYER, ...ORDER, [field]: undefined };

      await expect(getpayin.invoices.create(params as never)).rejects.toMatchObject({ field });
      expect(calls).toHaveLength(0);
    },
  );

  it('treats a blank customerId as absent: not sent, and the payer is required', async () => {
    const { getpayin, calls } = setup();

    await getpayin.invoices.create({ ...PAYER, ...ORDER, customerId: '   ' });
    expect(bodyOf(calls[0]!)).not.toHaveProperty('customer_id');

    await expect(
      getpayin.invoices.create({ customerId: '  ', ...ORDER } as never),
    ).rejects.toBeInstanceOf(GetpayinValidationError);
  });
});

describe('invoices.create with items', () => {
  const items = [
    { productId: '8c3f1e7a2b9d4', quantity: 2 },
    { productId: '5d2a9c7e1f3b8', quantity: 1 },
  ];

  it('sends the list, needs no order fields and no currency', async () => {
    const { getpayin, calls } = setup();

    await getpayin.invoices.create({ ...PAYER, items });

    const body = bodyOf(calls[0]!);

    expect(body.items).toEqual([
      { product_id: '8c3f1e7a2b9d4', quantity: 2 },
      { product_id: '5d2a9c7e1f3b8', quantity: 1 },
    ]);
    expect(body).not.toHaveProperty('order_title');
    expect(body).not.toHaveProperty('currency');
  });

  it.each(['orderTitle', 'orderAmount'] as const)('refuses %s next to items', async (field) => {
    const { getpayin, calls } = setup();

    await expect(
      getpayin.invoices.create({ ...PAYER, items, [field]: 'x' } as never),
    ).rejects.toMatchObject({ field });
    expect(calls).toHaveLength(0);
  });

  it.each(['orderTitle', 'orderAmount', 'currency'] as const)(
    'requires %s when there are no items',
    async (field) => {
      const { getpayin } = setup();

      await expect(
        getpayin.invoices.create({ ...PAYER, ...ORDER, [field]: undefined } as never),
      ).rejects.toMatchObject({ field });
    },
  );

  it.each([
    ['an empty list', []],
    ['51 entries', Array.from({ length: 51 }, () => ({ productId: 'p', quantity: 1 }))],
    ['a zero quantity', [{ productId: 'p', quantity: 0 }]],
    ['a quantity over 10000', [{ productId: 'p', quantity: 10001 }]],
    ['a decimal quantity', [{ productId: 'p', quantity: 1.5 }]],
    ['a text quantity', [{ productId: 'p', quantity: '2' }]],
    ['a blank product id', [{ productId: '  ', quantity: 1 }]],
    ['a product id over 64 characters', [{ productId: 'p'.repeat(65), quantity: 1 }]],
  ])('refuses %s before sending', async (_label, bad) => {
    const { getpayin, calls } = setup();

    await expect(getpayin.invoices.create({ ...PAYER, items: bad } as never)).rejects.toMatchObject(
      {
        field: 'items',
      },
    );
    expect(calls).toHaveLength(0);
  });

  it('accepts 1 and 50 entries and the largest quantity', async () => {
    const { getpayin } = setup();

    await getpayin.invoices.create({ ...PAYER, items: [{ productId: 'p', quantity: 10000 }] });
    await getpayin.invoices.create({
      ...PAYER,
      items: Array.from({ length: 50 }, (_, n) => ({ productId: `p${n}`, quantity: 1 })),
    });
  });
});

describe('invoices.create unsigned fields', () => {
  it('sends installments, the consent text and mode without signing them', async () => {
    const { getpayin, calls } = setup();

    await getpayin.invoices.create({
      ...PAYER,
      ...ORDER,
      installmentsEnabled: true,
      installments: 6,
      tokenize: true,
      mode: 'fields',
      tokenizationConsentText: 'I agree.',
    });

    const body = bodyOf(calls[0]!);
    const plain = await (async () => {
      const other = setup();
      await other.getpayin.invoices.create({ ...PAYER, ...ORDER });

      return bodyOf(other.calls[0]!);
    })();

    expect(body).toMatchObject({
      installments_enabled: '1',
      installments: '6',
      tokenize: '1',
      mode: 'fields',
      tokenization_consent_text: 'I agree.',
    });
    expect(body.signature).toBe(plain.signature);
    expect(body.signature_v2).toBe(plain.signature_v2);
  });

  it.each([1, 25, 2.5])('refuses installments %s', async (installments) => {
    const { getpayin } = setup();

    await expect(
      getpayin.invoices.create({ ...PAYER, ...ORDER, installmentsEnabled: true, installments }),
    ).rejects.toMatchObject({ field: 'installments' });
  });

  it('requires installments when installmentsEnabled is true', async () => {
    const { getpayin } = setup();

    await expect(
      getpayin.invoices.create({ ...PAYER, ...ORDER, installmentsEnabled: true }),
    ).rejects.toMatchObject({ field: 'installments' });
  });

  it('requires the consent text to keep a card with hosted fields', async () => {
    const { getpayin, calls } = setup();

    await expect(
      getpayin.invoices.create({ ...PAYER, ...ORDER, tokenize: true, mode: 'fields' }),
    ).rejects.toMatchObject({ field: 'tokenizationConsentText' });
    expect(calls).toHaveLength(0);

    await getpayin.invoices.create({ ...PAYER, ...ORDER, tokenize: true });
    expect(calls).toHaveLength(1);
  });
});

describe('invoices.create result', () => {
  it('returns externalReference, tokenizationId and the fields block', async () => {
    const { getpayin } = setup({
      success: true,
      data: {
        checkout_url: 'https://pay/c',
        invoice_id: 7,
        expires_at: '2026-12-25T10:00:00Z',
        external_reference: 'order-12',
        tokenization_id: 'tkz_1',
        fields: {
          client_token: 'ct',
          sdk_url: 'https://pay/sdk.js',
          origin: 'https://shop.example.com',
          expires_at: '2026-12-25T10:00:00Z',
        },
      },
    });

    expect(await getpayin.invoices.create({ ...PAYER, ...ORDER })).toEqual({
      checkoutUrl: 'https://pay/c',
      invoiceId: 7,
      expiresAt: '2026-12-25T10:00:00Z',
      externalReference: 'order-12',
      tokenizationId: 'tkz_1',
      fields: {
        clientToken: 'ct',
        sdkUrl: 'https://pay/sdk.js',
        origin: 'https://shop.example.com',
        expiresAt: '2026-12-25T10:00:00Z',
      },
    });
  });

  it('leaves externalReference out when the server returns none', async () => {
    const { getpayin } = setup();

    expect(await getpayin.invoices.create({ ...PAYER, ...ORDER })).not.toHaveProperty(
      'externalReference',
    );
  });
});
