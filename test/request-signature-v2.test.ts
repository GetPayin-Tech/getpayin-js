import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import {
  CARD_AUTHENTICATION_COMPLETE,
  CARD_AUTHENTICATION_SETUP,
  CARD_CHARGE,
  CARD_REVOKE,
  INVOICE_CREATE,
  PAYMENT_CHECK_STATUS,
  PAYMENT_REFUND,
  PAYMENT_REVERSE_AUTHORIZATION,
  PAYMENT_SETTLE,
  PAYMENT_VOID,
  RECURRING_CREATE,
  TOKENIZATION_CREATE,
  VCC_CHARGE,
} from '../src/internal/fieldOrders';
import type { EndpointSpec } from '../src/internal/fieldOrders';
import { buildRequestSignatureV2, buildSignedBody } from '../src/internal/sign-request';
import type { SignableValue } from '../src/internal/sign-request';
import type { CreateInvoiceParams } from '../src/types';
import { asciiUpperCase, serverTrim } from '../src/internal/trim';
import { buildSignatureV2, canonicalSignaturePayload } from '../src/signature';
import { fakeFetch } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

/**
 * Every expected value in this file comes from test/fixtures/golden-signatures-v2.json, which
 * GetPayIn produced with its own signing and trimming code.
 * Nothing here is derived from the SDK's builder.
 */
type AnySpec = EndpointSpec<any>;

const SPECS: Record<string, AnySpec> = {
  INVOICE_CREATE,
  CARD_AUTHENTICATION_SETUP,
  CARD_AUTHENTICATION_COMPLETE,
  PAYMENT_VOID,
  PAYMENT_REFUND,
  PAYMENT_SETTLE,
  PAYMENT_REVERSE_AUTHORIZATION,
  PAYMENT_CHECK_STATUS,
  VCC_CHARGE,
  CARD_CHARGE,
  CARD_REVOKE,
  RECURRING_CREATE,
  TOKENIZATION_CREATE,
};

describe('request signature_v2 against the server', () => {
  for (const testCase of golden.requests) {
    it(`signs "${testCase.name}" as the server does`, () => {
      const spec = SPECS[testCase.spec]!;
      const body = buildSignedBody(
        spec,
        testCase.sdkInput as Record<string, unknown>,
        'pub_token',
        golden.hashToken,
      );

      expect(spec.operation).toBe(testCase.operation);
      expect(body.signature_v2).toBe(testCase.signature_v2);
      expect(body.signature).toBe(testCase.signature);
      expect(body.token).toBe('pub_token');

      const sent = Object.fromEntries(
        Object.entries(body).filter(
          ([name]) => !['token', 'signature', 'signature_v2'].includes(name),
        ),
      );
      expect(sent).toEqual(testCase.body);
    });
  }

  it('rebuilds the exact text GetPayIn signs for a trimmed init with a blank field', () => {
    const testCase = golden.requests.find((c) => c.name.startsWith('init with invisible'))!;
    const sent = testCase.body as unknown as Record<string, string>;
    const signed = Object.fromEntries(
      Object.entries(sent).filter(([name]) => name !== 'return_state'),
    );

    expect(canonicalSignaturePayload('request', signed, testCase.operation)).toBe(
      testCase.signed_text_v2,
    );
  });

  it('signs a blank value as empty and still sends the field', () => {
    const testCase = golden.requests.find((c) => c.name.startsWith('init with invisible'))!;
    const body = buildSignedBody(
      INVOICE_CREATE,
      testCase.sdkInput as unknown as CreateInvoiceParams,
      'pub',
      golden.hashToken,
    );

    expect(body.address).toBe('');
    expect(testCase.signed_text_v2).toContain('\naddress=\n');
  });

  it('never trims return_state', () => {
    const body = buildSignedBody(
      INVOICE_CREATE,
      {
        firstName: 'A',
        lastName: 'B',
        email: 'a@b.co',
        orderTitle: 'T',
        orderAmount: '1',
        currency: 'USD',
        returnState: ' keep-me ',
      },
      'pub',
      'k',
    );

    expect(body.return_state).toBe(' keep-me ');
  });
});

describe('mandate calls', () => {
  for (const testCase of golden.mandates) {
    it(`signs recurring ${testCase.action} for the mandate uid`, async () => {
      const { fetch, calls } = fakeFetch(() => ({ json: { success: true, data: {} } }));
      const getpayin = new GetpayinClient({
        publicToken: 'pub_token',
        hashToken: golden.hashToken,
        fetch,
      });

      const action = testCase.action as 'status' | 'cancel' | 'pause' | 'resume' | 'pay-early';

      if (action === 'pay-early') {
        await getpayin.recurring.payEarly(testCase.mandate, 'next');
      } else {
        await getpayin.recurring[action](testCase.mandate);
      }

      const call = calls[0]!;
      const carried =
        action === 'status'
          ? Object.fromEntries(new URL(call.url).searchParams)
          : (JSON.parse(call.body!) as Record<string, string>);

      expect(carried.signature).toBe(testCase.signature);
      expect(carried.signature_v2).toBe(testCase.signature_v2);
    });
  }
});

describe('lists and the server operation names', () => {
  for (const testCase of golden.lists) {
    it(`signs "${testCase.name}" as the server does`, () => {
      const signature = buildRequestSignatureV2(
        testCase.operation,
        testCase.fields as unknown as Record<string, SignableValue>,
        golden.hashToken,
      );

      expect(signature).toBe(testCase.signature_v2);
    });
  }

  it('sorts items.10 before items.2, by byte order of the names', () => {
    const testCase = golden.lists.find((c) => c.name.startsWith('tokens.charge with twelve'))!;
    const lines = testCase.signed_text_v2.split('\n');

    expect(lines.indexOf('items.10.product_id=prod10')).toBeLessThan(
      lines.indexOf('items.2.product_id=prod2'),
    );
  });

  it('matches the server value for the documented init with items example', () => {
    const fields = {
      first_name: 'John',
      last_name: 'Doe',
      email: 'john.doe@example.com',
      items: [
        { product_id: '8c3f1e7a2b9d4', quantity: 2 },
        { product_id: '5d2a9c7e1f3b8', quantity: 1 },
      ],
    };

    expect(buildRequestSignatureV2('integration.v2.init', fields, 'secret')).toBe(
      'LRisETO/0rqspAndS0Gezem/0cs8VouuB8Vc/ZazrPE=',
    );
  });

  it('leaves out a field that is undefined or null, as a field that was never sent', () => {
    expect(
      buildRequestSignatureV2(
        'integration.v2.products.store',
        { name: 'a', images: undefined },
        'k',
      ),
    ).toBe(buildRequestSignatureV2('integration.v2.products.store', { name: 'a' }, 'k'));
  });

  it('binds the signature to the operation', () => {
    expect(buildSignatureV2('request', { invoice_id: '1' }, 'k', 'integration.void')).not.toBe(
      buildSignatureV2('request', { invoice_id: '1' }, 'k', 'integration.check-status'),
    );
  });
});

describe('trimming like the server', () => {
  it.each([
    ['a no-break space', ' '],
    ['a left-to-right mark', '‎'],
    ['a right-to-left mark', '‏'],
    ['an Arabic letter mark', '؜'],
    ['a zero-width space', '​'],
    ['a byte order mark', '﻿'],
    ['an ideographic space', '　'],
  ])('strips %s from both ends of a value before signing it', (_label, character) => {
    const body = buildSignedBody(
      PAYMENT_REFUND,
      { invoiceId: `${character}42${character}`, amount: `${character}10.50` },
      'pub',
      'k',
    );
    const plain = buildSignedBody(PAYMENT_REFUND, { invoiceId: '42', amount: '10.50' }, 'pub', 'k');

    expect(body.invoice_id).toBe('42');
    expect(body.amount).toBe('10.50');
    expect(body.signature).toBe(plain.signature);
    expect(body.signature_v2).toBe(plain.signature_v2);
  });

  it('trims the same code points as the server over the whole Unicode range', () => {
    const stripped = new Set(golden.trimmedCodePoints);

    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
        continue;
      }

      const character = String.fromCodePoint(codePoint);

      if ((serverTrim(character) === '') !== stripped.has(codePoint)) {
        throw new Error(`U+${codePoint.toString(16)} is trimmed differently from the server`);
      }
    }

    expect(stripped.size).toBe(golden.trimmedCodePoints.length);
  });

  it('matches the server on sample values, including inner characters it keeps', () => {
    for (const sample of golden.trimSamples) {
      expect(serverTrim(sample.raw), JSON.stringify(sample.raw)).toBe(sample.trimmed);
    }
  });

  it('is not the same as String.prototype.trim', () => {
    expect('​x​'.trim()).not.toBe(serverTrim('​x​'));
  });
});

describe('uppercase fields', () => {
  it('upper-cases ASCII letters only, as the server does', () => {
    expect(asciiUpperCase('egp')).toBe('EGP');
    expect(asciiUpperCase('straße')).toBe('STRAßE');
  });

  it('signs and sends a field the server upper-cases in its upper-cased form', () => {
    const spec: AnySpec = {
      method: 'POST',
      path: '/x',
      operation: 'integration.v2.tokens.init',
      fields: [{ sdk: 'currency', wire: 'currency', uppercase: true }],
    };

    const lower = buildSignedBody(spec, { currency: ' egp ' }, 'pub', 'k');
    const upper = buildSignedBody(spec, { currency: 'EGP' }, 'pub', 'k');

    expect(lower.currency).toBe('EGP');
    expect(lower.signature).toBe(upper.signature);
    expect(lower.signature_v2).toBe(upper.signature_v2);
  });
});
