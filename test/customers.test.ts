import { describe, expect, it } from 'vitest';
import { GetpayinClient } from '../src/client';
import {
  GetpayinApiError,
  GetpayinConflictError,
  GetpayinNotFoundError,
  GetpayinValidationError,
} from '../src/errors';
import { bodyOf, fakeFetch } from './helpers';
import type { FakeResponse } from './helpers';

const RAW_CUSTOMER = {
  id: '8a2b4c6d8e0f1',
  display_name: 'John Doe',
  first_name: 'John',
  last_name: 'Doe',
  contact_name: null,
  email: 'john.doe@example.com',
  phone: '+201000000000',
  website: null,
  vat_number: null,
  currency: 'EGP',
  external_reference: 'crm-42',
  created_at: '2026-12-24T10:00:00Z',
  updated_at: '2026-12-24T10:00:00Z',
};

const CUSTOMER = {
  id: '8a2b4c6d8e0f1',
  displayName: 'John Doe',
  firstName: 'John',
  lastName: 'Doe',
  contactName: null,
  email: 'john.doe@example.com',
  phone: '+201000000000',
  website: null,
  vatNumber: null,
  currency: 'EGP',
  externalReference: 'crm-42',
  createdAt: '2026-12-24T10:00:00Z',
  updatedAt: '2026-12-24T10:00:00Z',
};

const RANGE = { from: '2026-05-01', to: '2026-05-31', timezone: 'Africa/Cairo' };

function setup(response: FakeResponse) {
  const { fetch, calls } = fakeFetch(() => response);
  const getpayin = new GetpayinClient({
    publicToken: 'pub_token',
    hashToken: 'test_hash_token_abc123',
    fetch,
    maxRetries: 0,
  });

  return { getpayin, calls };
}

describe('customers', () => {
  it('lists a page with its meta', async () => {
    const { getpayin, calls } = setup({
      json: {
        success: true,
        data: [RAW_CUSTOMER],
        meta: { current_page: 1, last_page: 1, per_page: 20, total: 1 },
      },
    });

    expect(await getpayin.customers.list({ search: 'john', externalReference: 'crm-42' })).toEqual({
      data: [CUSTOMER],
      meta: { currentPage: 1, lastPage: 1, perPage: 20, total: 1 },
    });
    expect(new URL(calls[0]!.url).pathname).toBe('/api/v2/integration/customers');
    expect(new URL(calls[0]!.url).searchParams.get('external_reference')).toBe('crm-42');
  });

  it('creates a customer from camelCase fields and maps the answer', async () => {
    const { getpayin, calls } = setup({ status: 201, json: { success: true, data: RAW_CUSTOMER } });

    const customer = await getpayin.customers.create({
      firstName: 'John',
      lastName: 'Doe',
      vatNumber: 'EG123',
      externalReference: 'crm-42',
    });

    expect(customer).toEqual(CUSTOMER);
    expect(bodyOf(calls[0]!)).toMatchObject({
      first_name: 'John',
      last_name: 'Doe',
      vat_number: 'EG123',
      external_reference: 'crm-42',
      token: 'pub_token',
    });
  });

  it('refuses an update with no field', async () => {
    const { getpayin, calls } = setup({ json: {} });

    await expect(getpayin.customers.update('8a2b4c6d8e0f1', {})).rejects.toMatchObject({
      field: 'fields',
    });
    expect(calls).toHaveLength(0);
  });

  it('updates with PATCH and deletes with DELETE', async () => {
    const { getpayin, calls } = setup({ json: { success: true, data: RAW_CUSTOMER } });

    await getpayin.customers.update('8a2b4c6d8e0f1', { phone: '' });
    expect(calls[0]!.method).toBe('PATCH');
    expect(bodyOf(calls[0]!).phone).toBe('');

    const removal = setup({ json: { success: true, data: { deleted: true } } });
    expect(await removal.getpayin.customers.delete('8a2b4c6d8e0f1')).toEqual({ deleted: true });
    expect(removal.calls[0]!.method).toBe('DELETE');
  });

  it('maps 404, 409 and 422', async () => {
    const notFound = setup({
      status: 404,
      json: { success: false, data: { message: 'Customer not found for this integration.' } },
    });
    await expect(notFound.getpayin.customers.retrieve('x')).rejects.toBeInstanceOf(
      GetpayinNotFoundError,
    );

    const conflict = setup({
      status: 409,
      json: { success: false, data: { message: 'This customer has pay requests.' } },
    });
    await expect(conflict.getpayin.customers.delete('x')).rejects.toBeInstanceOf(
      GetpayinConflictError,
    );

    const invalid = setup({
      status: 422,
      json: {
        success: false,
        message: 'The given data was invalid.',
        errors: { email: ['Customer with this email already exists.'] },
      },
    });
    const error = await invalid.getpayin.customers
      .create({ firstName: 'A', lastName: 'B', email: 'a@b.co' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GetpayinApiError);
    expect((error as GetpayinApiError).errors).toHaveProperty('email');
  });

  it('maps stats with a series', async () => {
    const { getpayin } = setup({
      json: {
        success: true,
        data: {
          range: RANGE,
          customers: 10,
          added: 2,
          paying: 1,
          series: [{ period_start: '2026-05-01', added: 2, paying: 1 }],
        },
      },
    });

    expect(await getpayin.customers.stats()).toEqual({
      range: RANGE,
      customers: 10,
      added: 2,
      paying: 1,
      series: [{ periodStart: '2026-05-01', added: 2, paying: 1 }],
    });
  });

  it('maps one customer stats with money kept per currency', async () => {
    const { getpayin, calls } = setup({
      json: {
        success: true,
        data: {
          range: RANGE,
          payments_count: 3,
          paid: [
            { currency: 'EGP', amount: 150000 },
            { currency: 'USD', amount: 500 },
          ],
          refunded: [],
          last_payment_at: '2026-05-20',
          open_pay_requests: 1,
          series: [
            {
              period_start: '2026-05-01',
              payments_count: 3,
              paid: [{ currency: 'EGP', amount: 150000 }],
              refunded: [],
            },
          ],
        },
      },
    });

    const stats = await getpayin.customers.retrieveStats('8a2b4c6d8e0f1', {
      from: '2026-05-01',
      to: '2026-05-31',
      granularity: 'month',
    });

    expect(new URL(calls[0]!.url).pathname).toBe(
      '/api/v2/integration/customers/8a2b4c6d8e0f1/stats',
    );
    expect(stats.paid).toEqual([
      { currency: 'EGP', amount: 150000 },
      { currency: 'USD', amount: 500 },
    ]);
    expect(stats).toMatchObject({
      paymentsCount: 3,
      refunded: [],
      lastPaymentAt: '2026-05-20',
      openPayRequests: 1,
      series: [{ periodStart: '2026-05-01', paymentsCount: 3 }],
    });
  });

  it('maps the top list with each customer in full', async () => {
    const { getpayin } = setup({
      json: {
        success: true,
        data: {
          range: { from: null, to: null, timezone: 'UTC' },
          limit: 10,
          customers: [
            { customer: RAW_CUSTOMER, payments_count: 4, paid: [{ currency: 'EGP', amount: 9 }] },
          ],
        },
      },
    });

    expect(await getpayin.customers.top()).toEqual({
      range: { from: null, to: null, timezone: 'UTC' },
      limit: 10,
      customers: [{ customer: CUSTOMER, paymentsCount: 4, paid: [{ currency: 'EGP', amount: 9 }] }],
    });
  });

  it.each(['.', '..'])('refuses the id %j before sending', async (id) => {
    const { getpayin, calls } = setup({ json: {} });

    await expect(getpayin.customers.retrieve(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    await expect(getpayin.customers.update(id, { firstName: 'A' })).rejects.toBeInstanceOf(
      GetpayinValidationError,
    );
    await expect(getpayin.customers.delete(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    expect(calls).toHaveLength(0);
  });
});
