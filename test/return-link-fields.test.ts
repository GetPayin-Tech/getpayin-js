import { describe, expect, it } from 'vitest';
import { GetpayinSignatureError } from '../src/errors';
import { ReturnLinks } from '../src/return-links';
import { buildSignatureV2 } from '../src/signature';
import { fakeConfig } from './helpers';

const HASH_TOKEN = 'test_hash_token_abc123';
const links = new ReturnLinks(fakeConfig());

function link(fields: Record<string, string>, extra: Record<string, string> = {}): string {
  const signature = buildSignatureV2('redirect', fields, HASH_TOKEN);

  return `https://shop.example.com/return?${new URLSearchParams({
    ...fields,
    ...extra,
    signature_v2: signature,
  }).toString()}`;
}

const full = {
  success: '1',
  invoice_id: '4512',
  invoice_status: 'PAID',
  message: 'Payment successful',
};

describe('return link fields under version 2', () => {
  it('verifies a link that carries every core field', () => {
    expect(links.isValid(link(full), { context: 'redirect' })).toBe(true);
  });

  it.each(['success', 'invoice_id', 'invoice_status'])('refuses a link with no %s', (field) => {
    const fields: Record<string, string> = { ...full };
    delete fields[field];

    expect(() => links.verify(link(fields), { context: 'redirect' })).toThrow(
      GetpayinSignatureError,
    );
  });

  it('keeps a __proto__ parameter as a parameter instead of dropping it', () => {
    const verified = links.verify(link(full, { ['__proto__']: 'x' }), { context: 'redirect' });

    expect(Object.prototype.hasOwnProperty.call(verified.raw, '__proto__')).toBe(true);
  });

  it('returns a raw object with the ordinary Object methods', () => {
    const verified = links.verify(link(full, { ['__proto__']: 'x' }), { context: 'redirect' });

    expect(Object.getPrototypeOf(verified.raw)).toBe(Object.prototype);
    expect(verified.raw.hasOwnProperty).toBe(Object.prototype.hasOwnProperty);
    expect(String(verified.raw)).toBe('[object Object]');
    expect(Object.getOwnPropertyDescriptor(verified.raw, '__proto__')?.value).toBe('x');
  });
});
