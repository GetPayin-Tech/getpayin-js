import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import { GetpayinApiError } from '../src/errors';
import { buildSignature, buildSignatureV2 } from '../src/signature';
import { bodyOf, fakeFetch } from './helpers';

const HASH = 'test_hash_token_abc123';

function mandateV2(action: string): string {
  return buildSignatureV2('request', { mandate: 'M1' }, HASH, `integration.v2.recurring.${action}`);
}

function client(data: unknown): {
  getpayin: GetpayinClient;
  calls: ReturnType<typeof fakeFetch>['calls'];
} {
  const { fetch, calls } = fakeFetch(() => ({ json: data }));
  const getpayin = new GetpayinClient({ publicToken: 'pub_token', hashToken: HASH, fetch });

  return { getpayin, calls };
}

describe('invoices.create', () => {
  it('POSTs to v2 init with a signed body and maps the checkout result', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: {
        checkout_url: 'https://pay/checkout',
        invoice_id: 42,
        expires_at: '2026-08-03T11:00:00Z',
      },
    });

    const result = await getpayin.invoices.create({
      firstName: 'John',
      lastName: 'Doe',
      email: 'j@x.com',
      orderTitle: 'Plan',
      orderAmount: 100,
      currency: 'USD',
    });

    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/v2/integration/init');
    const body = bodyOf(calls[0]!);
    expect(body.token).toBe('pub_token');
    expect(body.first_name).toBe('John');
    expect(body).toHaveProperty('signature');
    expect(result).toEqual({
      checkoutUrl: 'https://pay/checkout',
      invoiceId: 42,
      expiresAt: '2026-08-03T11:00:00Z',
    });
  });

  it('sends tokenize and surfaces the tokenization id', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: {
        checkout_url: 'https://pay/checkout',
        invoice_id: 42,
        expires_at: '2026-08-03T11:00:00Z',
        tokenization_id: '9f2c1b7a4e5d6',
      },
    });

    const result = await getpayin.invoices.create({
      firstName: 'John',
      lastName: 'Doe',
      email: 'j@x.com',
      orderTitle: 'Plan',
      orderAmount: 100,
      currency: 'USD',
      tokenize: true,
    });

    expect(bodyOf(calls[0]!).tokenize).toBe('1');
    expect(result.tokenizationId).toBe('9f2c1b7a4e5d6');
  });

  it('sends mode and maps the hosted fields handoff', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: {
        checkout_url: 'https://pay/checkout',
        invoice_id: 42,
        expires_at: '2026-08-03T11:00:00Z',
        fields: {
          client_token: 'ct_abc',
          sdk_url: 'https://pay/sdk/paylink-fields-v1.js',
          origin: 'https://shop.example.com',
          expires_at: '2026-08-03T11:00:00Z',
        },
      },
    });

    const result = await getpayin.invoices.create({
      firstName: 'John',
      lastName: 'Doe',
      email: 'j@x.com',
      orderTitle: 'Plan',
      orderAmount: 100,
      currency: 'USD',
      mode: 'fields',
    });

    expect(bodyOf(calls[0]!).mode).toBe('fields');
    expect(result.fields?.clientToken).toBe('ct_abc');
    expect(result.fields?.origin).toBe('https://shop.example.com');
    expect(result.checkoutUrl).toBe('https://pay/checkout');
  });

  /** Absent whenever the account did not keep a card, so it must not appear as undefined noise. */
  it('omits the tokenization id when the API did not return one', async () => {
    const { getpayin } = client({
      success: true,
      data: {
        checkout_url: 'https://pay/checkout',
        invoice_id: 42,
        expires_at: '2026-08-03T11:00:00Z',
      },
    });

    const result = await getpayin.invoices.create({
      firstName: 'John',
      lastName: 'Doe',
      email: 'j@x.com',
      orderTitle: 'Plan',
      orderAmount: 100,
      currency: 'USD',
    });

    expect(result).not.toHaveProperty('tokenizationId');
  });
});

describe('payments', () => {
  it('refund forwards the Idempotency-Key and maps refundAmount', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: { invoice_id: 7, paid_status: 'refunded', auth_code: 'A1', refund_amount: 10.5 },
    });

    const result = await getpayin.payments.refund(
      { invoiceId: 7, amount: '10.50' },
      { idempotencyKey: 'idem-1' },
    );

    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/integration/refund');
    expect(calls[0]?.headers['Idempotency-Key']).toBe('idem-1');
    expect(bodyOf(calls[0]!).amount).toBe('10.50');
    expect(result).toEqual({
      invoiceId: 7,
      paidStatus: 'refunded',
      authCode: 'A1',
      refundAmount: 10.5,
    });
  });

  it('void maps a null auth_code', async () => {
    const { getpayin } = client({
      success: true,
      data: { invoice_id: 7, paid_status: 'voided', auth_code: null },
    });
    const result = await getpayin.payments.void({ invoiceId: 7 });

    expect(result).toEqual({ invoiceId: 7, paidStatus: 'voided', authCode: null });
  });

  it('settle POSTs invoice_id and amount in signed order', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: { invoice_id: 7, paid_status: 'PAID', auth_code: 'A2' },
    });

    const result = await getpayin.payments.settle({ invoiceId: 7, amount: '50.00' });

    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/integration/settle');
    const body = bodyOf(calls[0]!);
    expect(body.invoice_id).toBe('7');
    expect(body.amount).toBe('50.00');
    expect(body.signature).toBe(buildSignature(['7', '50.00'], HASH));
    expect(result).toEqual({ invoiceId: 7, paidStatus: 'PAID', authCode: 'A2' });
  });

  it('reverseAuthorization POSTs to the reverse-authorization path', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: { invoice_id: 7, paid_status: 'UNPAID', auth_code: null },
    });

    const result = await getpayin.payments.reverseAuthorization({ invoiceId: 7 });

    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/integration/reverse-authorization');
    expect(result.paidStatus).toBe('UNPAID');
  });

  it('checkStatus maps the current gateway status', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: { invoice_id: 7, paid_status: 'PAID', auth_code: 'A3' },
    });

    const result = await getpayin.payments.checkStatus({ invoiceId: 7 });

    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/integration/check-status');
    expect(result).toEqual({ invoiceId: 7, paidStatus: 'PAID', authCode: 'A3' });
  });
});

describe('cards', () => {
  it('createTokenization posts to tokens/init with both signatures and maps the result', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: {
        tokenization_id: 'tz_1',
        tokenization_url: 'https://pay.getpayin.com/integration/checkout?x=1',
        verification_amount: 100,
        verification_currency: 'EGP',
        external_reference: 'tok-ref-1',
        status: 'pending',
        card_token: null,
        expires_at: '2026-12-25T12:00:00+00:00',
      },
    });

    const result = await getpayin.cards.createTokenization({
      firstName: 'A',
      lastName: 'B',
      externalReference: 'tok-ref-1',
      currency: 'egp',
    });

    const body = bodyOf(calls[0]!);
    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/v2/integration/tokens/init');
    expect(body.currency).toBe('EGP');
    expect(body).toHaveProperty('signature');
    expect(body).toHaveProperty('signature_v2');
    expect(body).not.toHaveProperty('card_number');
    expect(result).toEqual({
      tokenizationId: 'tz_1',
      tokenizationUrl: 'https://pay.getpayin.com/integration/checkout?x=1',
      verificationAmount: 100,
      verificationCurrency: 'EGP',
      externalReference: 'tok-ref-1',
      status: 'pending',
      cardToken: null,
      expiresAt: '2026-12-25T12:00:00+00:00',
    });
  });

  it('createTokenization returns the card of a run that already finished', async () => {
    const { getpayin } = client({
      success: true,
      data: {
        tokenization_id: 'tz_1',
        tokenization_url: 'https://pay.getpayin.com/integration/checkout?x=1',
        verification_amount: 100,
        verification_currency: 'EGP',
        external_reference: null,
        status: 'completed',
        card_token: 'CRD-9a07',
        expires_at: '2026-12-25T12:00:00+00:00',
      },
    });

    const result = await getpayin.cards.createTokenization({ firstName: 'A', lastName: 'B' });

    expect(result.status).toBe('completed');
    expect(result.cardToken).toBe('CRD-9a07');
    expect(result.externalReference).toBeNull();
  });

  it('revoke returns the message even though the envelope has no data', async () => {
    const { getpayin } = client({ success: true, message: 'Token revoked.' });
    const result = await getpayin.cards.revoke({ cardToken: 'tok_1' });

    expect(result).toEqual({ message: 'Token revoked.' });
  });

  it('charge maps the token-charge result and signs card_token first', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: {
        invoice_id: 11,
        invoice_number: 'INV-11',
        amount: 100,
        currency: 'USD',
        paid_status: 'PAID',
        card_token: 'tok_1',
      },
    });

    const result = await getpayin.cards.charge({
      cardToken: 'tok_1',
      initiator: 'merchant',
      firstName: 'A',
      lastName: 'B',
      currency: 'USD',
      price: '100.00',
      product: 'Rebill',
      country: 'EG',
      address: 'a',
      city: 'c',
    });

    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/v2/integration/tokens/charge');
    const body = bodyOf(calls[0]!);
    expect(body.card_token).toBe('tok_1');
    expect(body.initiator).toBe('merchant');
    expect(body.signature).toBe(
      buildSignature(
        ['tok_1', 'merchant', 'A', 'B', 'USD', '100.00', 'Rebill', 'EG', 'a', 'c'],
        HASH,
      ),
    );
    expect(result).toEqual({
      requiresAuthentication: false,
      invoiceId: 11,
      invoiceNumber: 'INV-11',
      amount: 100,
      currency: 'USD',
      paidStatus: 'PAID',
      cardToken: 'tok_1',
    });
  });

  it('revoke falls back to a default message when the server sends none', async () => {
    const { getpayin } = client({ success: true, data: {} });
    const result = await getpayin.cards.revoke({ cardToken: 'tok_1' });

    expect(result).toEqual({ message: 'Token revoked.' });
  });

  it('createTokenization rejects with a forbidden error when card saving is not enabled', async () => {
    const { fetch } = fakeFetch(() => ({
      status: 403,
      json: {
        success: false,
        message:
          'Hosted card tokenization requires Cybersource Unified Checkout on this account. Please contact the business team.',
      },
    }));
    const getpayin = new GetpayinClient({ publicToken: 'pub_token', hashToken: HASH, fetch });

    const error = (await getpayin.cards
      .createTokenization({ firstName: 'A', lastName: 'B' })
      .catch((e: unknown) => e)) as GetpayinApiError;

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error.isForbidden).toBe(true);
  });
});

describe('recurring', () => {
  it('status uses a GET with token+signature in the query (mandate-uid signature)', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: {
        mandate_id: 'M1',
        status: 'active',
        amount: 250,
        completed_cycles: 2,
        total_cycles: 12,
        next_charge_at: '2026-09-01',
      },
    });

    const result = await getpayin.recurring.status('M1');

    const expectedSig = buildSignature(['M1'], HASH);
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url).toContain('/api/v2/integration/recurring/M1?');
    expect(calls[0]?.url).toContain(`signature=${encodeURIComponent(expectedSig)}`);
    expect(calls[0]?.url).toContain(`signature_v2=${encodeURIComponent(mandateV2('status'))}`);
    expect(calls[0]?.body).toBeUndefined();
    expect(result).toMatchObject({
      mandateId: 'M1',
      completedCycles: 2,
      totalCycles: 12,
      nextChargeAt: '2026-09-01',
    });
  });

  it('create POSTs to recurring init and maps the mandate result', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: {
        checkout_url: 'https://pay/checkout',
        mandate_id: 'M9',
        invoice_id: 90,
        expires_at: '2026-08-03T11:00:00Z',
      },
    });

    const result = await getpayin.recurring.create(
      {
        firstName: 'Sam',
        lastName: 'Doe',
        email: 's@x.com',
        orderTitle: 'Gold',
        orderAmount: '250.00',
        currency: 'USD',
        cadenceInterval: 'month',
        cadenceCount: 1,
        totalCycles: 12,
        consentText: 'I authorise recurring monthly charges.',
      },
      { idempotencyKey: 'sub-42' },
    );

    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/v2/integration/recurring/init');
    expect(calls[0]?.headers['Idempotency-Key']).toBe('sub-42');
    expect(bodyOf(calls[0]!).cadence_interval).toBe('month');
    expect(result).toEqual({
      checkoutUrl: 'https://pay/checkout',
      mandateId: 'M9',
      invoiceId: 90,
      expiresAt: '2026-08-03T11:00:00Z',
    });
  });

  it('pause and resume POST to their action paths', async () => {
    const paused = client({ success: true, data: { paused: true, status: 'paused' } });
    expect(await paused.getpayin.recurring.pause('M1')).toEqual({ paused: true, status: 'paused' });
    expect(paused.calls[0]?.url).toBe(
      'https://pay.getpayin.com/api/v2/integration/recurring/M1/pause',
    );

    const resumed = client({ success: true, data: { resumed: true, status: 'active' } });
    expect(await resumed.getpayin.recurring.resume('M1')).toEqual({
      resumed: true,
      status: 'active',
    });
    expect(resumed.calls[0]?.url).toBe(
      'https://pay.getpayin.com/api/v2/integration/recurring/M1/resume',
    );
  });

  it('URL-encodes a mandate id with path-unsafe characters', async () => {
    const { getpayin, calls } = client({ success: true, data: { cancelled: true, status: 'x' } });

    await getpayin.recurring.cancel('M/1 2');

    expect(calls[0]?.url).toContain('/recurring/M%2F1%202/cancel');
  });

  it('cancel POSTs to the action path with a mandate-uid signature body', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: { cancelled: true, status: 'cancelled' },
    });

    const result = await getpayin.recurring.cancel('M1');

    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/v2/integration/recurring/M1/cancel');
    expect(bodyOf(calls[0]!)).toEqual({
      token: 'pub_token',
      signature: buildSignature(['M1'], HASH),
      signature_v2: mandateV2('cancel'),
    });
    expect(result).toEqual({ cancelled: true, status: 'cancelled' });
  });
});

describe('vcc.charge', () => {
  it('maps the charge result', async () => {
    const { getpayin, calls } = client({
      success: true,
      data: {
        invoice_id: 9,
        invoice_number: 'INV-9',
        amount: 100,
        currency: 'USD',
        paid_status: 'PAID',
      },
    });

    const result = await getpayin.vcc.charge({
      firstName: 'S',
      lastName: 'S',
      currencyId: 1,
      price: 100,
      product: 'p',
      cardNumber: '4111111111111111',
      cardExpiryMonth: '12',
      cardExpiryYear: '2030',
      country: 'EG',
      address: 'a',
      city: 'c',
    });

    expect(calls[0]?.url).toBe('https://pay.getpayin.com/api/v2/integration/vcc/charge');
    expect(result).toEqual({
      invoiceId: 9,
      invoiceNumber: 'INV-9',
      amount: 100,
      currency: 'USD',
      paidStatus: 'PAID',
    });
  });
});
