import { describe, expect, it } from 'vitest';
import { GetpayinSignatureError, GetpayinValidationError } from '../src/errors';
import { buildSignature, buildSignatureV2, canonicalSignaturePayload } from '../src/signature';
import { WebhookEventType } from '../src/types';
import type { WebhookPayload } from '../src/types';
import { Webhooks } from '../src/webhooks';
import { fakeConfig } from './helpers';
import golden from './fixtures/golden-signatures.json';
import goldenV2 from './fixtures/golden-signatures-v2.json';

const HASH_TOKEN = 'test_hash_token_abc123';
const webhooks = new Webhooks(fakeConfig());
const webhookCases = golden.cases.filter((c) => c.endpoint === 'WEBHOOK');
const V1 = { requireSignatureV2: false };

interface ServerWebhook {
  name: string;
  payload: Record<string, unknown>;
  signature: string;
  signature_v2: string;
  signed_text_v2: string;
}

const serverWebhooks = goldenV2.webhooks as unknown as ServerWebhook[];

/**
 * A webhook exactly as the server sends it, both signatures included. Computed
 * by GetPayIn's own signing code.
 */
function serverPayload(name: string): WebhookPayload {
  const found = serverWebhooks.find((w) => w.name.startsWith(name));
  if (!found) {
    throw new Error(`missing server webhook fixture: ${name}`);
  }

  return {
    ...found.payload,
    signature: found.signature,
    signature_v2: found.signature_v2,
  } as WebhookPayload;
}

function withoutV2(payload: WebhookPayload): WebhookPayload {
  const copy = { ...payload };
  delete copy.signature_v2;

  return copy;
}

function payloadFor(name: string): WebhookPayload {
  const testCase = webhookCases.find((c) => c.name.includes(name));
  if (!testCase) {
    throw new Error(`missing webhook fixture: ${name}`);
  }

  return { ...(testCase.input as WebhookPayload), signature: testCase.expected };
}

describe('Webhooks.verify', () => {
  it('verifies every webhook golden vector', () => {
    for (const testCase of webhookCases) {
      const payload = { ...(testCase.input as WebhookPayload), signature: testCase.expected };
      expect(() => webhooks.verify(payload, V1), testCase.name).not.toThrow();
    }
  });

  it('returns a camelCase event with a boolean success and the raw body', () => {
    const event = webhooks.verify(serverPayload('subscription.charged, mandate block'));

    expect(event.signatureVersion).toBe(2);
    expect(event.event).toBe('subscription.charged');
    expect(event.success).toBe(true);
    expect(event.invoiceId).toBe(555);
    expect(event.mandateId).toBe('M-1');
    expect(event.subscriptionStatus).toBe('active');
    expect(event.raw.event).toBe('subscription.charged');
  });

  it('exposes the saved card from a card_token.created event', () => {
    const event = webhooks.verify(serverPayload('card_token.created'));

    expect(event.event).toBe(WebhookEventType.CardTokenCreated);
    expect(event.tokenizationId).toBe('TKZ-4f21');
    expect(event.cardToken).toBe('CRD-9a07');
    expect(event.cardBrand).toBe('VISA');
    expect(event.cardLast4).toBe('4242');
    expect(event.cardExpMonth).toBe('12');
    expect(event.cardExpYear).toBe('2029');
    expect(event.externalReference).toBe('cust-42');
  });

  it('verifies a card_token.failed event, which carries no card at all', () => {
    const event = webhooks.verify(serverPayload('card_token.failed'));

    expect(event.success).toBe(false);
    expect(event.tokenizationId).toBe('TKZ-4f22');
    expect(event.cardToken).toBeUndefined();
    expect(event.cardLast4).toBeUndefined();
  });

  it('throws when a card field is changed, proving the card is signed', () => {
    const payload = serverPayload('card_token.created');
    payload.card_last4 = '1111';

    expect(() => webhooks.verify(payload)).toThrow(GetpayinSignatureError);
  });

  it('signs external_reference where the tokenization block puts it, not the mandate slot', () => {
    const payload = withoutV2(serverPayload('card_token.created'));
    const mandateOrder = [
      '1',
      '7781',
      'REVERSED',
      'Card stored for future payments.',
      'cust-42',
      'TKZ-4f21',
      'CRD-9a07',
      'VISA',
      '4242',
      '12',
      '2029',
    ];

    expect(payload.signature).not.toBe(buildSignature(mandateOrder, HASH_TOKEN));
    expect(webhooks.isValid(payload, V1)).toBe(true);
  });

  it('verifies a payload delivered as a JSON string', () => {
    const event = webhooks.verify(JSON.stringify(serverPayload('invoice.paid, message null')));

    expect(event.invoiceId).toBe(4512);
    expect(event.message).toBeNull();
  });

  it('throws when the signature does not match a changed field', () => {
    const payload = payloadFor('invoice.paid');
    payload.invoice_status = 'VOIDED';

    expect(() => webhooks.verify(payload, V1)).toThrow(GetpayinSignatureError);
  });

  it('throws when the signature is missing', () => {
    const payload = payloadFor('invoice.paid');
    delete payload.signature;

    expect(() => webhooks.verify(payload, V1)).toThrow(GetpayinSignatureError);
  });

  it('throws when verified with the wrong hashToken', () => {
    expect(() =>
      webhooks.verify(payloadFor('invoice.paid'), { ...V1, hashToken: 'wrong' }),
    ).toThrow(GetpayinSignatureError);
  });

  it('throws GetpayinSignatureError on non-JSON string input', () => {
    expect(() => webhooks.verify('not json{')).toThrow(GetpayinSignatureError);
  });

  it('rejects an added optional field absent from the signed invoice.paid vector', () => {
    const payload = serverPayload('invoice.paid, message null');
    payload.mandate_id = 'sneaky';

    expect(() => webhooks.verify(payload)).toThrow(GetpayinSignatureError);
  });
});

/**
 * GetPayIn signs every webhook field except a short list of exceptions. Whether
 * a field is signed therefore depends on whether it is on that list, and
 * OPTIONAL_SIGNED must match that decision exactly, in both directions.
 *
 * `auth_code` is on the list of exceptions, so it is sent but unsigned and must
 * not take part in verification. The same holds for any field outside both
 * signed lists, so unrelated additions to the webhook payload cannot break
 * existing integrations.
 */
describe('signed-field membership is an either/or', () => {
  it('ignores payload fields the server sends but does not sign (the auth_code precedent)', () => {
    const payload = payloadFor('invoice.paid');

    payload.auth_code = 'AUTH123';
    expect(webhooks.isValid(payload, V1)).toBe(true);

    payload.some_future_field = 'whatever';
    expect(webhooks.isValid(payload, V1)).toBe(true);
  });

  it('does not sign the refund extras, which the server adds after it hashes', () => {
    const refunded = serverPayload('invoice.refunded');

    expect(refunded.refund_amount).toBe('10.50');
    expect(webhooks.isValid(withoutV2(refunded), V1)).toBe(true);
    expect(webhooks.isValid(refunded)).toBe(true);

    expect(webhooks.isValid({ ...refunded, refund_amount: '999.00' }, V1)).toBe(true);
    expect(webhooks.isValid({ ...refunded, refund_currency: 'USD' }, V1)).toBe(true);
  });
});

describe('Webhooks.isValid', () => {
  it('returns true for a valid payload and false for a changed one', () => {
    expect(webhooks.isValid(payloadFor('invoice.paid'), V1)).toBe(true);

    const changed = payloadFor('invoice.paid');
    changed.invoice_id = 999;

    expect(webhooks.isValid(changed, V1)).toBe(false);
  });
});

describe('WebhookEventType', () => {
  it('is a runtime value whose entries match the wire event names', () => {
    expect(WebhookEventType.InvoicePaid).toBe('invoice.paid');
    expect(WebhookEventType.SubscriptionCharged).toBe('subscription.charged');
    expect(WebhookEventType.CardTokenChargeFailed).toBe('card_token.charge_failed');

    const names = Object.values(WebhookEventType);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(/^[a-z_]+\.[a-z_]+$/);
    }
  });

  it('lists exactly the events the server can send', () => {
    expect([...Object.values(WebhookEventType)].sort()).toEqual([...goldenV2.webhookEvents].sort());
  });

  it('covers every event name the golden webhook fixtures use', () => {
    const known = new Set<string>(Object.values(WebhookEventType));

    for (const testCase of webhookCases) {
      expect(known, testCase.name).toContain((testCase.input as WebhookPayload).event);
    }
  });
});

describe('signature_v2 verification', () => {
  it('verifies every webhook the server signed, under both signatures', () => {
    for (const found of serverWebhooks) {
      const payload = serverPayload(found.name);
      const legacy = withoutV2(payload);

      expect(webhooks.isValid(payload), `${found.name} (v2)`).toBe(true);
      expect(webhooks.isValid(legacy, V1), `${found.name} (v1)`).toBe(true);
    }
  });

  it('rebuilds the exact text the server signed, field by field', () => {
    for (const found of serverWebhooks) {
      const fields: Record<string, string> = {};
      for (const [key, value] of Object.entries(found.payload)) {
        if (
          [
            'event_triggered_at',
            'timezone',
            'auth_code',
            'refund_amount',
            'refund_currency',
          ].includes(key)
        ) {
          continue;
        }
        fields[key] = value === null ? '' : String(value);
      }

      expect(canonicalSignaturePayload('webhook', fields), found.name).toBe(found.signed_text_v2);
      expect(buildSignatureV2('webhook', fields, HASH_TOKEN), found.name).toBe(found.signature_v2);
    }
  });

  it('refuses a changed event name, which version 1 never covered', () => {
    const payload = serverPayload('invoice.not_paid');
    const renamed = { ...payload, event: 'invoice.paid' };

    expect(() => webhooks.verify(renamed)).toThrow(GetpayinSignatureError);
  });

  it('refuses a v2 payload whose signature_v2 is wrong even when version 1 would verify', () => {
    const payload = serverPayload('invoice.paid, message null');

    expect(webhooks.isValid(payload)).toBe(true);
    expect(webhooks.isValid({ ...payload, signature_v2: 'AAAA' })).toBe(false);
    expect(webhooks.isValid({ ...payload, signature_v2: '' })).toBe(false);
  });

  it('treats a null signature_v2 as absent, which the default refuses', () => {
    const withNullV2 = {
      ...serverPayload('invoice.paid, message null'),
      signature_v2: null as never,
    };

    expect(webhooks.isValid(withNullV2, V1)).toBe(true);
    expect(webhooks.isValid(withNullV2)).toBe(false);
  });

  it('refuses a payload without signature_v2 by default', () => {
    const legacy = withoutV2(serverPayload('invoice.paid, message null'));

    expect(webhooks.isValid(legacy, V1)).toBe(true);
    expect(webhooks.isValid(legacy)).toBe(false);
    expect(webhooks.isValid(legacy, { requireSignatureV2: true })).toBe(false);
    expect(() => webhooks.verify(legacy)).toThrow('Webhook payload is missing signature_v2.');
    expect(
      webhooks.isValid(serverPayload('invoice.paid, message null'), { requireSignatureV2: true }),
    ).toBe(true);
  });

  it('signs external_reference on a plain invoice event, in both versions', () => {
    const payload = serverPayload('invoice.paid with an external_reference');

    expect(webhooks.isValid(payload)).toBe(true);
    expect(webhooks.isValid(withoutV2(payload), V1)).toBe(true);
    expect(webhooks.isValid({ ...payload, external_reference: '1058' })).toBe(false);
    expect(webhooks.isValid(withoutV2({ ...payload, external_reference: '1058' }), V1)).toBe(false);
  });

  it('leaves auth_code, event_triggered_at and timezone out of the signature', () => {
    const payload = serverPayload('invoice.paid with an external_reference');

    expect(
      webhooks.isValid({
        ...payload,
        auth_code: 'OTHER',
        event_triggered_at: '2030-01-01T00:00:00+00:00',
        timezone: 'EET',
      }),
    ).toBe(true);
  });

  it('refuses a field the signature does not cover', () => {
    const payload = serverPayload('invoice.paid, message null');

    expect(webhooks.isValid({ ...payload, mandate_id: 'sneaky' })).toBe(false);
    expect(webhooks.isValid({ ...payload, some_future_field: 'x' })).toBe(false);
  });

  it('refuses a value that is not a scalar', () => {
    const payload = serverPayload('invoice.paid, message null');

    expect(webhooks.isValid({ ...payload, message: { nested: true } as never })).toBe(false);
  });

  it('exposes the refund extras as unsigned information', () => {
    const event = webhooks.verify(serverPayload('invoice.refunded'));

    expect(event.refundAmount).toBe('10.50');
    expect(event.refundCurrency).toBe('EGP');
    expect(event.authCode).toBe('A1B2C3');
    expect(event.externalReference).toBe('1057');
  });

  it('fills a mandate reference slot where the server puts it', () => {
    const event = webhooks.verify(
      serverPayload('subscription.charged, mandate without a reference'),
    );

    expect(event.externalReference).toBe('order-77');
  });
});

describe('version 1 verification, when signature_v2 is absent', () => {
  it('exposes only the four core fields and no verified event name', () => {
    const event = webhooks.verify(
      withoutV2(serverPayload('subscription.charged, mandate block')),
      V1,
    );

    expect(event.signatureVersion).toBe(1);
    expect(event.event).toBeUndefined();
    expect(event.unverifiedEvent).toBe('subscription.charged');
    expect(event.success).toBe(true);
    expect(event.invoiceId).toBe(555);
    expect(event.invoiceStatus).toBe('PAID');
    expect(event.message).toBeUndefined();
    expect(event.unverifiedMessage).toBe('ok');
    expect(event.mandateId).toBeUndefined();
    expect(event.externalReference).toBeUndefined();
    expect(event.authCode).toBeUndefined();
    expect(event.raw.mandate_id).toBe('M-1');
  });

  it('appends external_reference after message on an invoice with one and no block', () => {
    const payload = withoutV2(serverPayload('invoice.paid with an external_reference'));

    expect(payload.signature).toBe(
      buildSignature(['1', '4512', 'PAID', 'Payment successful', '1057'], HASH_TOKEN),
    );
    expect(webhooks.isValid(payload, V1)).toBe(true);
  });

  it('refuses a version 1 payload whose invoice_id is not a number', () => {
    const payload = {
      event: 'invoice.paid',
      success: 1,
      invoice_id: 'abc',
      invoice_status: 'PAID',
      message: 'Payment successful',
      signature: buildSignature(['1', 'abc', 'PAID', 'Payment successful'], HASH_TOKEN),
    } as unknown as WebhookPayload;

    expect(() => webhooks.verify(payload, V1)).toThrow(GetpayinSignatureError);
  });

  it.each([
    ['a success that is not 0 or 1', { success: 2 }],
    ['a success that is empty', { success: '' }],
    ['an invoice_id with a sign', { invoice_id: '-4512' }],
    ['an invoice_id that is not a whole number', { invoice_id: 45.12 }],
    ['an invoice_id with letters', { invoice_id: '45x12' }],
    ['an unknown invoice_status', { invoice_status: 'PAID2' }],
    ['a message that is not text', { message: 7 }],
  ])('refuses %s even with a signature that matches the text', (_label, change) => {
    const core: Record<string, unknown> = {
      success: 1,
      invoice_id: 4512,
      invoice_status: 'PAID',
      message: 'ok',
      ...change,
    };
    const signature = buildSignature(
      ['success', 'invoice_id', 'invoice_status', 'message'].map((key) => String(core[key] ?? '')),
      HASH_TOKEN,
    );

    expect(
      webhooks.isValid({ event: 'invoice.paid', ...core, signature } as WebhookPayload, V1),
    ).toBe(false);
  });

  it('accepts the authorization statuses a held payment reports', () => {
    for (const status of ['AUTHORIZED', 'CAPTURED', 'VOIDED', 'PARTIALLY_REFUNDED']) {
      const signature = buildSignature(['1', '9', status, ''], HASH_TOKEN);

      expect(
        webhooks.isValid(
          {
            event: 'invoice.authorized',
            success: 1,
            invoice_id: 9,
            invoice_status: status,
            message: null,
            signature,
          },
          V1,
        ),
        status,
      ).toBe(true);
    }
  });

  it('does not let a return link pass as an invoice.paid webhook under version 2', () => {
    const link = buildSignature(['0', '4513', 'UNPAID', 'Declined'], HASH_TOKEN);
    const linkAsWebhook: WebhookPayload = {
      event: 'invoice.paid',
      success: 0,
      invoice_id: 4513,
      invoice_status: 'UNPAID',
      message: 'Declined',
      signature: link,
      signature_v2: 'bm90LXRoZS1yaWdodC1zaWduYXR1cmU=',
    };

    expect(webhooks.isValid(linkAsWebhook)).toBe(false);
  });
});

describe('requireSignatureV2 default', () => {
  it('accepts a payload with signature_v2 without the option', () => {
    expect(webhooks.isValid(serverPayload('invoice.paid, message null'))).toBe(true);
  });

  it('refuses a payload without signature_v2 unless requireSignatureV2 is false', () => {
    const legacy = withoutV2(serverPayload('invoice.paid, message null'));

    expect(() => webhooks.verify(legacy)).toThrow(GetpayinSignatureError);
    expect(webhooks.isValid(legacy, {})).toBe(false);
    expect(webhooks.verify(legacy, { requireSignatureV2: false }).signatureVersion).toBe(1);
  });
});

describe('hashToken override', () => {
  it.each(['', '   ', null, 12, {}])('throws GetpayinValidationError for %j', (value) => {
    const payload = serverPayload('invoice.paid, message null');
    const options = { hashToken: value as never };

    expect(() => webhooks.verify(payload, options)).toThrow(GetpayinValidationError);
    expect(() => webhooks.isValid(payload, options)).toThrow(GetpayinValidationError);
  });

  it('uses a non-empty override in place of the client token', () => {
    const payload = serverPayload('invoice.paid, message null');

    expect(webhooks.isValid(payload, { hashToken: HASH_TOKEN })).toBe(true);
    expect(webhooks.isValid(payload, { hashToken: 'another_token' })).toBe(false);
  });
});

describe('a body that is not a JSON object', () => {
  it.each([null, 7, true, [], [{ event: 'invoice.paid' }]])(
    'is refused as a signature error: %j',
    (body) => {
      expect(() => webhooks.verify(body as never)).toThrow(GetpayinSignatureError);
      expect(() => webhooks.verify(body as never)).toThrow('Webhook payload is not a JSON object.');
      expect(webhooks.isValid(body as never)).toBe(false);
    },
  );

  it('refuses text that is not JSON as a signature error and keeps the cause', () => {
    let caught: unknown;

    try {
      webhooks.verify('not json{');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(GetpayinSignatureError);
    expect((caught as Error).cause).toBeInstanceOf(SyntaxError);
    expect(webhooks.isValid('not json{')).toBe(false);
  });

  it.each(['null', '7', '"text"', 'true', '[]', '[1]'])('is refused when sent as %s', (body) => {
    expect(() => webhooks.verify(body)).toThrow(GetpayinSignatureError);
    expect(webhooks.isValid(body)).toBe(false);
  });
});
