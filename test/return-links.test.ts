import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import { GetpayinSignatureError, GetpayinValidationError } from '../src/errors';
import { ReturnLinks } from '../src/return-links';
import type { ReturnLinkContext } from '../src/return-links';
import { buildSignature } from '../src/signature';
import { fakeConfig } from './helpers';
import golden from './fixtures/golden-signatures-v2.json';

/**
 * The links below were built by GetPayIn's own code, including the parameters it adds outside
 * the signatures.
 */
const HASH = golden.hashToken;
const links = new ReturnLinks(fakeConfig());

interface GoldenLink {
  name: string;
  context: string;
  url: string;
  signature: string;
  signature_v2: string;
  fields: Record<string, string | number | null>;
  unsigned: Record<string, string>;
}

const goldenLinks = golden.returnLinks as unknown as GoldenLink[];

function linkFor(name: string): GoldenLink {
  const found = goldenLinks.find((l) => l.name.startsWith(name));
  if (!found) {
    throw new Error(`missing return link fixture: ${name}`);
  }

  return found;
}

function without(url: string, parameter: string): string {
  return url.replace(new RegExp(`([?&])${parameter}=[^&]*&?`), '$1').replace(/[?&]$/, '');
}

describe('ReturnLinks.verify against links the server built', () => {
  for (const testCase of goldenLinks) {
    it(`verifies "${testCase.name}" under signature_v2`, () => {
      const link = links.verify(testCase.url, { context: testCase.context as ReturnLinkContext });

      expect(link.signatureVersion).toBe(2);
      expect(link.success).toBe(Number(testCase.fields.success) === 1);
      expect(link.invoiceId).toBe(Number(testCase.fields.invoice_id));
      expect(link.invoiceStatus).toBe(testCase.fields.invoice_status);
      expect(link.message).toBe(testCase.fields.message ?? '');
      expect(link.externalReference).toBe(
        testCase.fields.external_reference === undefined
          ? undefined
          : String(testCase.fields.external_reference),
      );
      expect(link.state).toBe(testCase.unsigned.state);
      expect(link.unverifiedAuthCode).toBe(testCase.unsigned.auth_code);
      expect(link.unverifiedCardToken).toBe(testCase.unsigned.card_token);
    });

    it(`verifies "${testCase.name}" under signature when signature_v2 is absent`, () => {
      const link = links.verify(without(testCase.url, 'signature_v2'), {
        context: testCase.context as ReturnLinkContext,
        requireSignatureV2: false,
      });

      expect(link.signatureVersion).toBe(1);
      expect(link.invoiceId).toBe(Number(testCase.fields.invoice_id));
      expect(link.message).toBeUndefined();
      expect(link.unverifiedMessage).toBe(testCase.fields.message ?? '');
      expect(link.externalReference).toBeUndefined();
    });
  }

  it('accepts the query string alone, a URL, URLSearchParams and a plain object', () => {
    const testCase = linkFor('redirect, paid, with an external_reference');
    const url = new URL(testCase.url);

    for (const input of [
      testCase.url.slice(testCase.url.indexOf('?') + 1),
      url,
      url.searchParams,
      Object.fromEntries(url.searchParams),
    ]) {
      expect(links.isValid(input, { context: 'redirect' })).toBe(true);
    }
  });

  it.each(['state', 'auth_code', 'card_token', 'success', 'invoice_id', 'message', 'signature_v2'])(
    'refuses an array value for %s in an object link',
    (name) => {
      const testCase = linkFor('redirect, paid, with an auth code');
      const params: Record<string, unknown> = Object.fromEntries(
        new URL(testCase.url).searchParams,
      );
      params[name] = [params[name] ?? 'x'];

      expect(() => links.verify(params as never, { context: 'redirect' })).toThrow(
        GetpayinSignatureError,
      );
    },
  );

  it('does not let an array state flatten into the expected state', () => {
    const testCase = linkFor('redirect, paid, with an auth code');
    const params: Record<string, unknown> = Object.fromEntries(new URL(testCase.url).searchParams);
    params.state = ['abc', 'def'];

    expect(() =>
      links.verify(params as never, { context: 'redirect', expectedState: 'abc,def' }),
    ).toThrow(GetpayinSignatureError);
  });

  it('reads a bare query that holds a "://" in a value as a query', () => {
    const testCase = linkFor('redirect, paid, with an auth code');
    const query = `${testCase.url.slice(testCase.url.indexOf('?') + 1)}&next=http://x`;

    expect(links.verify(query, { context: 'redirect' }).success).toBe(true);
  });

  it('accepts a bare query with one leading "?" and nothing before it', () => {
    const testCase = linkFor('redirect, paid, with an auth code');
    const query = testCase.url.slice(testCase.url.indexOf('?') + 1);

    expect(links.verify(`?${query}`, { context: 'redirect' }).success).toBe(true);
  });

  it('refuses a second leading "?" in a bare query', () => {
    const testCase = linkFor('redirect, paid, with an auth code');
    const query = testCase.url.slice(testCase.url.indexOf('?') + 1);

    expect(() => links.verify(`??${query}`, { context: 'redirect' })).toThrow(
      GetpayinSignatureError,
    );
  });

  it('refuses a raw "?" inside a bare query', () => {
    const testCase = linkFor('redirect, paid, with an auth code');
    const query = testCase.url.slice(testCase.url.indexOf('?') + 1);

    expect(() => links.verify(`junk?${query}`, { context: 'redirect' })).toThrow(
      GetpayinSignatureError,
    );
  });

  it('refuses a second raw "?" in a full link', () => {
    const testCase = linkFor('redirect, paid, with an auth code');

    expect(() => links.verify(`${testCase.url}&x=?y`, { context: 'redirect' })).toThrow(
      GetpayinSignatureError,
    );
  });

  it.each(['full link', 'bare query', 'path'])('refuses a raw "#" in a %s', (form) => {
    const testCase = linkFor('redirect, paid, with an auth code');
    const query = testCase.url.slice(testCase.url.indexOf('?') + 1);
    const input = { 'full link': testCase.url, 'bare query': query, path: `/return?${query}` }[
      form
    ];

    expect(() => links.verify(`${input}#frag`, { context: 'redirect' })).toThrow(
      GetpayinSignatureError,
    );
    expect(() => links.verify(`${input}&x=a#b`, { context: 'redirect' })).toThrow(
      GetpayinSignatureError,
    );
  });

  it('accepts a path link', () => {
    const testCase = linkFor('redirect, paid, with an auth code');
    const query = testCase.url.slice(testCase.url.indexOf('?') + 1);

    expect(links.isValid(`/return?${query}`, { context: 'redirect' })).toBe(true);
  });

  it('refuses the arrays and nested objects an Express "qs" query holds', () => {
    const testCase = linkFor('redirect, paid, with an auth code');
    const parsed: Record<string, unknown> = Object.fromEntries(new URL(testCase.url).searchParams);

    for (const name of ['state', 'success', 'signature_v2']) {
      for (const bad of [['a', 'b'], { 0: 'a' }, { x: { y: 'z' } }]) {
        expect(() =>
          links.verify({ ...parsed, [name]: bad } as never, { context: 'redirect' }),
        ).toThrow(GetpayinSignatureError);
      }
    }
  });

  it('ignores parameters the merchant put on its own return address', () => {
    const testCase = linkFor('redirect, paid, with an auth code');

    expect(testCase.url).toContain('order=5');
    expect(links.isValid(testCase.url, { context: 'redirect' })).toBe(true);
  });

  it('verifies an app deep link whose empty message was dropped from the query', () => {
    const testCase = linkFor('app deep link');

    expect(new URL(testCase.url.replace('myapp:', 'https:')).searchParams.has('message')).toBe(
      false,
    );
    expect(links.verify(testCase.url, { context: 'app_return' }).message).toBe('');
  });
});

describe('ReturnLinks.verify refusals', () => {
  const paid = linkFor('redirect, paid, with an external_reference');

  it('refuses a link verified for the wrong context', () => {
    expect(links.isValid(paid.url, { context: 'app_return' })).toBe(false);
    expect(links.isValid(linkFor('app return link').url, { context: 'redirect' })).toBe(false);
  });

  it('refuses a changed signed field under both signatures', () => {
    for (const [from, to] of [
      ['invoice_status=PAID', 'invoice_status=REFUNDED'],
      ['external_reference=1057', 'external_reference=1058'],
      ['invoice_id=4512', 'invoice_id=4513'],
      ['success=1', 'success=0'],
    ] as const) {
      const changed = paid.url.replace(from, to);

      expect(changed).not.toBe(paid.url);
      expect(links.isValid(changed, { context: 'redirect' }), `${from} v2`).toBe(false);
      expect(
        links.isValid(without(changed, 'signature_v2'), {
          context: 'redirect',
          requireSignatureV2: false,
        }),
        `${from} v1`,
      ).toBe(false);
    }
  });

  it('does not fall back to version 1 when signature_v2 is present but wrong', () => {
    const changed = paid.url.replace(/signature_v2=[^&]*/, 'signature_v2=AAAA');

    expect(links.isValid(changed, { context: 'redirect' })).toBe(false);
  });

  it('refuses a link that lost signature_v2 by default', () => {
    const stripped = without(paid.url, 'signature_v2');

    expect(links.isValid(stripped, { context: 'redirect' })).toBe(false);
    expect(links.isValid(stripped, { context: 'redirect', requireSignatureV2: true })).toBe(false);
    expect(links.isValid(stripped, { context: 'redirect', requireSignatureV2: false })).toBe(true);
  });

  it('refuses a link with no signature at all', () => {
    expect(() =>
      links.verify('https://shop.example.com/return?success=1&invoice_id=1&invoice_status=PAID', {
        context: 'redirect',
      }),
    ).toThrow(GetpayinSignatureError);
  });

  it('refuses a repeated signed parameter', () => {
    expect(links.isValid(`${paid.url}&invoice_id=1`, { context: 'redirect' })).toBe(false);
    expect(links.isValid(`${paid.url}&state=a&state=b`, { context: 'redirect' })).toBe(false);
  });

  it('refuses a version 1 link whose success is not 0 or 1', () => {
    const v1 = (success: string): string =>
      'https://shop.example.com/return?' +
      new URLSearchParams({
        success,
        invoice_id: '4512',
        invoice_status: 'PAID',
        message: 'Payment successful',
        signature: buildSignature([success, '4512', 'PAID', 'Payment successful'], HASH),
      }).toString();
    const options = { context: 'redirect', requireSignatureV2: false } as const;

    expect(links.isValid(v1('1'), options)).toBe(true);
    expect(links.isValid(v1('2'), options)).toBe(false);
  });

  it('does not treat parameters outside the signatures as verified', () => {
    const changed = paid.url
      .replace(/auth_code=[^&]*/, 'auth_code=OTHER')
      .replace(/card_token=[^&]*/, 'card_token=OTHER');

    expect(links.isValid(changed, { context: 'redirect' })).toBe(true);
    expect(links.verify(changed, { context: 'redirect' }).unverifiedCardToken).toBe('OTHER');
  });
});

describe('ReturnLinks.verify expectedState', () => {
  const paid = linkFor('redirect, paid, with an external_reference');

  it('accepts a link whose state matches', () => {
    expect(links.isValid(paid.url, { context: 'redirect', expectedState: 'Zz09' })).toBe(true);
  });

  it('refuses a link whose state differs or is missing', () => {
    expect(links.isValid(paid.url, { context: 'redirect', expectedState: 'Zz10' })).toBe(false);
    expect(
      links.isValid(paid.url.replace(/&state=[^&]*/, ''), {
        context: 'redirect',
        expectedState: 'Zz09',
      }),
    ).toBe(false);
  });

  it('refuses a state that differs even when both signatures verify', () => {
    const otherState = paid.url.replace('state=Zz09', 'state=guessed');

    expect(links.isValid(otherState, { context: 'redirect' })).toBe(true);
    expect(links.isValid(otherState, { context: 'redirect', expectedState: 'Zz09' })).toBe(false);
  });

  it.each([undefined, null as never])(
    'refuses a link when the expectedState key is present but holds %j',
    (expectedState) => {
      expect(links.isValid(paid.url, { context: 'redirect', expectedState })).toBe(false);
      expect(links.isValid(paid.url, { context: 'redirect' })).toBe(true);
    },
  );

  it('refuses an empty expectedState even when the link carries an empty state', () => {
    const emptyState = paid.url.replace('state=Zz09', 'state=');

    expect(emptyState).toMatch(/[?&]state=$/);
    expect(links.isValid(emptyState, { context: 'redirect' })).toBe(true);
    expect(links.isValid(emptyState, { context: 'redirect', expectedState: '' })).toBe(false);
  });

  it('does not read state when none is expected', () => {
    expect(links.verify(paid.url, { context: 'redirect' }).state).toBe('Zz09');
  });
});

describe('ReturnLinks hashToken override', () => {
  it('checks the hashToken before it reads a malformed link', () => {
    expect(() => links.verify('/return?a=1#x', { context: 'redirect', hashToken: '' })).toThrow(
      GetpayinValidationError,
    );
  });

  it.each(['', '   ', null, 12, {}])('throws GetpayinValidationError for %j', (value) => {
    const testCase = linkFor('redirect, declined');
    const options = { context: 'redirect' as const, hashToken: value as never };

    expect(() => links.verify(testCase.url, options)).toThrow(GetpayinValidationError);
    expect(() => links.isValid(testCase.url, options)).toThrow(GetpayinValidationError);
  });
});

describe('GetpayinClient.returnLinks', () => {
  it('is wired to the client hashToken', () => {
    const getpayin = new GetpayinClient({ publicToken: 'pub', hashToken: HASH });
    const testCase = linkFor('redirect, declined');

    expect(getpayin.returnLinks.isValid(testCase.url, { context: 'redirect' })).toBe(true);
    expect(
      getpayin.returnLinks.isValid(testCase.url, { context: 'redirect', hashToken: 'other' }),
    ).toBe(false);
  });
});
