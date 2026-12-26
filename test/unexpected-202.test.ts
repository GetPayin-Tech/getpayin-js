import { describe, expect, it } from 'vitest';
import { GetpayinChargeUnconfirmedError } from '../src/errors';
import type { GetpayinApiError } from '../src/errors';
import { CHARGES, setup } from './money-calls';

const DATA = {
  invoice_id: 9,
  invoice_number: 'INV-9',
  amount: 100,
  currency: 'USD',
  paid_status: 'paid',
  card_token: 'tok_1',
};

describe('a 202 on a call the server never answers with 202', () => {
  it.each([CHARGES[1]!, CHARGES[2]!])(
    '%s throws GetpayinChargeUnconfirmedError with status 202, even with a full data object',
    async (_n, call) => {
      const { getpayin, calls } = setup({ status: 202, json: { success: true, data: DATA } });

      const error = await call(getpayin).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
      expect((error as GetpayinApiError).status).toBe(202);
      expect((error as Error).message).toContain('outcome of the charge is unknown');
      expect(calls).toHaveLength(1);
    },
  );

  it.each([CHARGES[1]!, CHARGES[2]!])('%s still resolves a 200', async (_n, call) => {
    const { getpayin } = setup({ status: 200, json: { success: true, data: DATA } });

    await expect(call(getpayin)).resolves.toMatchObject({ invoiceId: 9 });
  });

  it('keeps a 201 on cards.charge a result', async () => {
    const { getpayin } = setup({ status: 201, json: { success: true, data: DATA } });

    await expect(CHARGES[0]![1](getpayin)).resolves.toMatchObject({ invoiceId: 9 });
  });

  it.each([
    ['a full data object', { success: true, data: DATA }],
    ['data a string', { success: true, data: 'x' }],
    ['data a list', { success: true, data: [DATA] }],
    ['no data', { success: true }],
  ])(
    'cards.charge names the missing authentication step for a 202 with %s',
    async (_name, json) => {
      const { getpayin } = setup({ status: 202, json });

      const error = await CHARGES[0]![1](getpayin).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
      expect((error as GetpayinApiError).status).toBe(202);
      expect((error as Error).message).toContain('answered 202 without asking for authentication');
      expect((error as Error).message).not.toContain('not a JSON object');
    },
  );
});
