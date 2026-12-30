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

describe('a 200 whose success is not true on vcc.charge and cards.completeAuthentication', () => {
  it.each([CHARGES[1]!, CHARGES[2]!])('%s resolves a 200 with success true', async (_n, call) => {
    const { getpayin } = setup({ status: 200, json: { success: true, data: DATA } });

    await expect(call(getpayin)).resolves.toMatchObject({ invoiceId: 9 });
  });

  it.each([
    ['missing', { data: DATA }],
    ['the string "1"', { success: '1', data: DATA }],
    ['the number 1', { success: 1, data: DATA }],
    ['null', { success: null, data: DATA }],
  ])('throws a 200 with success %s as an unconfirmed charge', async (_label, json) => {
    for (const [, call] of [CHARGES[1]!, CHARGES[2]!]) {
      const { getpayin, calls } = setup({ status: 200, json });

      const error = await call(getpayin).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
      expect((error as GetpayinApiError).status).toBe(200);
      expect((error as Error).message).toContain('without success set to true');
      expect(calls).toHaveLength(1);
    }
  });
});
