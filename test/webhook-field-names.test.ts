import { describe, expect, it } from 'vitest';
import { GetpayinSignatureError } from '../src/errors';
import { buildSignature, buildSignatureV2 } from '../src/signature';
import { Webhooks } from '../src/webhooks';
import { fakeConfig } from './helpers';

const HASH_TOKEN = 'test_hash_token_abc123';
const webhooks = new Webhooks(fakeConfig());

/**
 * A webhook signed the way GetPayIn signs one: version 2 over every field but
 * the unsigned ones with the event name among them, version 1 over the values
 * without it.
 */
function signed(fields: Record<string, unknown>): Record<string, unknown> {
  const signable: Record<string, string> = {};
  const v1: string[] = [];

  for (const [key, value] of Object.entries(fields)) {
    if (['event', 'event_triggered_at', 'timezone'].includes(key)) {
      continue;
    }

    signable[key] = value === null ? '' : String(value);
    v1.push(signable[key]);
  }

  return {
    ...fields,
    signature: buildSignature(v1, HASH_TOKEN),
    signature_v2: buildSignatureV2(
      'webhook',
      fields.event === undefined ? signable : { ...signable, event: String(fields.event) },
      HASH_TOKEN,
    ),
  };
}

const genuine = signed({
  event: 'invoice.not_paid',
  event_triggered_at: 't',
  timezone: 'UTC',
  success: 0,
  invoice_id: 4512,
  invoice_status: 'UNPAID',
  message: 'Declined',
  external_reference: 'order-1057',
});

/** Re-sign a payload whose names the server never sends, so only the name check can stop it. */
function reshaped(change: (payload: Record<string, unknown>) => void): Record<string, unknown> {
  const payload = { ...genuine };
  change(payload);

  return payload;
}

describe('version 2 checks the field names', () => {
  it('verifies the genuine delivery', () => {
    expect(webhooks.isValid(genuine as never)).toBe(true);
  });

  it('refuses a field name that holds a separator and a value (event)', () => {
    const changed = reshaped((p) => {
      delete p.event;
      delete p.external_reference;
      p['event=invoice.not_paid\nexternal_reference'] = 'order-1057';
    });

    expect(() => webhooks.verify(changed as never)).toThrow(GetpayinSignatureError);
  });

  it('refuses a field name that holds a separator and a value (invoice_status)', () => {
    const changed = reshaped((p) => {
      delete p.invoice_status;
      delete p.message;
      p['invoice_status=UNPAID\nmessage'] = 'Declined';
    });

    expect(() => webhooks.verify(changed as never)).toThrow(GetpayinSignatureError);
  });

  it('refuses a __proto__ key instead of dropping it', () => {
    const raw = JSON.stringify(genuine).replace(/^\{/, '{"__proto__":"x",');

    expect(() => webhooks.verify(raw)).toThrow(GetpayinSignatureError);
  });

  it.each(['Event', 'event-name', 'event name', 'événement', ''])('refuses the key %j', (name) => {
    const changed = reshaped((p) => {
      p[name] = 'x';
    });

    expect(() => webhooks.verify(changed as never)).toThrow(GetpayinSignatureError);
  });

  it.each(['event', 'success', 'invoice_id', 'invoice_status', 'message'])(
    'refuses a version 2 payload with no %s',
    (field) => {
      const full = signed({
        event: 'invoice.paid',
        success: 1,
        invoice_id: 9,
        invoice_status: 'PAID',
        message: 'ok',
      });
      const partial = { ...full };
      delete partial[field];
      const rebuilt = signed(
        Object.fromEntries(
          Object.entries(partial).filter(([k]) => k !== 'signature' && k !== 'signature_v2'),
        ),
      );

      expect(() => webhooks.verify(rebuilt as never)).toThrow(GetpayinSignatureError);
    },
  );
});
