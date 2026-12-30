import { describe, expect, it } from 'vitest';
import { GetpayinChargeUnconfirmedError, GetpayinOutcomeUnknownError } from '../src/errors';
import type { GetpayinApiError } from '../src/errors';
import type { Call } from './money-calls';
import { ACTIONS, CHARGES, setup } from './money-calls';

const TOKEN_CHARGE = {
  invoice_id: 9,
  invoice_number: 'INV-9',
  amount: 100,
  currency: 'USD',
  paid_status: 'paid',
  card_token: 'tok_1',
};

const VCC = {
  invoice_id: 9,
  invoice_number: 'INV-9',
  amount: 100,
  currency: 'USD',
  paid_status: 'paid',
};

const PAYMENT = { invoice_id: 9, paid_status: 'paid', auth_code: 'A1' };

const REQUIRED: ReadonlyArray<[string, Call, Record<string, unknown>, number]> = [
  [CHARGES[0]![0], CHARGES[0]![1], TOKEN_CHARGE, 201],
  [CHARGES[1]![0], CHARGES[1]![1], TOKEN_CHARGE, 200],
  [CHARGES[2]![0], CHARGES[2]![1], VCC, 200],
  [ACTIONS[0]![0], ACTIONS[0]![1], PAYMENT, 200],
  [ACTIONS[1]![0], ACTIONS[1]![1], PAYMENT, 200],
  [ACTIONS[2]![0], ACTIONS[2]![1], PAYMENT, 200],
  [ACTIONS[3]![0], ACTIONS[3]![1], { ...PAYMENT, refund_amount: 5 }, 200],
];

describe.each(REQUIRED)('%s', (name, call, full, status) => {
  const isCharge = CHARGES.some(([n]) => n === name);
  const field = Object.keys(full)[1]!;

  it('resolves when every required field is present', async () => {
    const { getpayin } = setup({ status, json: { success: true, data: full } });

    await expect(call(getpayin)).resolves.toBeDefined();
  });

  it.each(Object.keys(full).filter((k) => !['auth_code', 'refund_amount'].includes(k)))(
    'throws the unknown-outcome error with the real status when %s is missing',
    async (missing) => {
      const data = { ...full };
      delete data[missing];
      const { getpayin, calls } = setup({ status, json: { success: true, data } });

      const error = await call(getpayin).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(
        isCharge ? GetpayinChargeUnconfirmedError : GetpayinOutcomeUnknownError,
      );
      expect((error as GetpayinApiError).status).toBe(status);
      expect((error as Error).message).toContain(missing);
      expect(calls).toHaveLength(1);
    },
  );

  it('treats a null required field as missing', async () => {
    const { getpayin } = setup({
      status,
      json: { success: true, data: { ...full, [field]: null } },
    });

    const error = await call(getpayin).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinOutcomeUnknownError);
  });
});

describe('optional fields', () => {
  it('resolves a payment without auth_code', async () => {
    const { getpayin } = setup({
      status: 200,
      json: { success: true, data: { invoice_id: 9, paid_status: 'paid' } },
    });

    await expect(getpayin.payments.void({ invoiceId: 9 })).resolves.toEqual({
      invoiceId: 9,
      paidStatus: 'paid',
      authCode: null,
    });
  });

  it('resolves a refund with a null refund_amount', async () => {
    const { getpayin } = setup({
      status: 200,
      json: { success: true, data: { ...PAYMENT, refund_amount: null } },
    });

    await expect(getpayin.payments.refund({ invoiceId: 9, amount: '5.00' })).resolves.toMatchObject(
      {
        refundAmount: null,
      },
    );
  });

  it('resolves a zero amount', async () => {
    const { getpayin } = setup({
      status: 200,
      json: { success: true, data: { ...VCC, amount: 0 } },
    });

    await expect(CHARGES[2]![1](getpayin)).resolves.toMatchObject({ amount: 0 });
  });

  it('does not require fields on a read', async () => {
    const { getpayin } = setup({ status: 200, json: { success: true, data: {} } });

    await expect(getpayin.payments.checkStatus({ invoiceId: 9 })).resolves.toBeDefined();
  });
});
