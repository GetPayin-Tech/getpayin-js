import { describe, expect, it } from 'vitest';
import {
  GetpayinApiError,
  GetpayinChargeUnconfirmedError,
  GetpayinOutcomeUnknownError,
} from '../src/errors';
import { ACTIONS, CHARGES, setup } from './money-calls';

const REFUSAL = { success: false, message: 'Declined.' };

describe('a 2xx answer with success false on a money call', () => {
  it.each(CHARGES)(
    '%s throws GetpayinChargeUnconfirmedError with the real status',
    async (_n, call) => {
      const { getpayin, calls } = setup({ status: 200, json: REFUSAL });

      const error = await call(getpayin).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinChargeUnconfirmedError);
      expect((error as GetpayinApiError).status).toBe(200);
      expect((error as Error).message).toContain('success');
      expect((error as Error).message).toContain('outcome of the charge is unknown');
      expect(calls).toHaveLength(1);
    },
  );

  it.each(ACTIONS)(
    '%s throws GetpayinOutcomeUnknownError with the real status',
    async (_n, call) => {
      const { getpayin, calls } = setup({ status: 201, json: REFUSAL });

      const error = await call(getpayin).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(GetpayinOutcomeUnknownError);
      expect(error).not.toBeInstanceOf(GetpayinChargeUnconfirmedError);
      expect((error as GetpayinApiError).status).toBe(201);
      expect(calls).toHaveLength(1);
    },
  );

  it('keeps a 422 decline a plain GetpayinApiError', async () => {
    const { getpayin } = setup({ status: 422, json: REFUSAL });

    const error = await getpayin.cards
      .charge({
        cardToken: 't',
        initiator: 'customer',
        currency: 'USD',
        price: '1.00',
        product: 'W',
      })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error).not.toBeInstanceOf(GetpayinOutcomeUnknownError);
  });

  it('keeps a plain GetpayinApiError on a read', async () => {
    const { getpayin } = setup({ status: 200, json: REFUSAL });

    const error = await getpayin.payments.checkStatus({ invoiceId: 7 }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect(error).not.toBeInstanceOf(GetpayinOutcomeUnknownError);
  });
});
