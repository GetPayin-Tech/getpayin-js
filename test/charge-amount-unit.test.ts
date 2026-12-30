import { describe, expect, it } from 'vitest';
import { CHARGES, setup } from './money-calls';

const DATA = {
  invoice_id: 9,
  invoice_number: 'INV-9',
  amount: 10000,
  currency: 'USD',
  paid_status: 'paid',
  card_token: 'tok_1',
};

/**
 * The `price` a charge sends is in major units (`'100.00'`), but the `amount` in
 * the answer is the invoice total in minor units, so the SDK returns the integer
 * the server sent without converting it.
 */
describe('the amount of a charge answer', () => {
  it.each(CHARGES)('%s reads back the minor-unit integer unchanged', async (_name, call) => {
    const { getpayin } = setup({ status: 201, json: { success: true, data: DATA } });

    await expect(call(getpayin)).resolves.toMatchObject({ amount: 10000 });
  });
});
