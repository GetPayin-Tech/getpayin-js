import { describe, expect, it } from 'vitest';
import { ReturnLinks } from '../src/return-links';
import { buildSignature } from '../src/signature';
import { Webhooks } from '../src/webhooks';
import { fakeConfig } from './helpers';

const HASH_TOKEN = 'test_hash_token_abc123';
const webhooks = new Webhooks(fakeConfig());
const links = new ReturnLinks(fakeConfig());

/**
 * Version 2 binds each value to its field and to the event, so the SDK trusts
 * more fields under it. Under version 1 the result leaves `message` unverified.
 */
describe('version 1 does not vouch for message', () => {
  const core = ['0', '4512', 'UNPAID', 'Payment declined', '1057'];

  it('leaves a webhook message unverified under version 1', () => {
    const event = webhooks.verify(
      {
        event: 'invoice.not_paid',
        success: 0,
        invoice_id: 4512,
        invoice_status: 'UNPAID',
        message: 'Payment declined',
        external_reference: '1057',
        signature: buildSignature(core, HASH_TOKEN),
      },
      { requireSignatureV2: false },
    );

    expect(event.signatureVersion).toBe(1);
    expect(event.message).toBeUndefined();
    expect(event.unverifiedMessage).toBe('Payment declined');
    expect(event.invoiceStatus).toBe('UNPAID');
  });

  it('leaves a return link message unverified under version 1', () => {
    const link = links.verify(
      {
        success: '0',
        invoice_id: '4512',
        invoice_status: 'UNPAID',
        message: 'Payment declined',
        external_reference: '1057',
        signature: buildSignature(core, HASH_TOKEN),
      },
      { context: 'redirect', requireSignatureV2: false },
    );

    expect(link.signatureVersion).toBe(1);
    expect(link.message).toBeUndefined();
    expect(link.unverifiedMessage).toBe('Payment declined');
  });
});
