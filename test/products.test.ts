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

const HASH = 'test_hash_token_abc123';

const RAW_PRODUCT = {
  id: '6f1c2a9b8d3e4',
  name: 'Coffee beans 1 kg',
  description: 'Whole beans',
  price: 12345,
  currency: 'USD',
  unit: 'Box',
  images: ['https://cdn.example.com/beans.png'],
  external_reference: 'sku-1001',
  created_at: '2026-12-24T10:00:00Z',
  updated_at: '2026-12-24T11:00:00Z',
};

const PRODUCT = {
  id: '6f1c2a9b8d3e4',
  name: 'Coffee beans 1 kg',
  description: 'Whole beans',
  price: 12345,
  currency: 'USD',
  unit: 'Box',
  images: ['https://cdn.example.com/beans.png'],
  externalReference: 'sku-1001',
  createdAt: '2026-12-24T10:00:00Z',
  updatedAt: '2026-12-24T11:00:00Z',
};

function setup(response: FakeResponse | (() => FakeResponse), maxRetries = 0) {
  const { fetch, calls } = fakeFetch(typeof response === 'function' ? response : () => response);
  const getpayin = new GetpayinClient({
    publicToken: 'pub_token',
    hashToken: HASH,
    fetch,
    maxRetries,
  });

  return { getpayin, calls };
}

describe('products.list', () => {
  it('maps the page and the meta, and sends the signature in the query', async () => {
    const { getpayin, calls } = setup({
      json: {
        success: true,
        data: [RAW_PRODUCT],
        meta: { current_page: 2, last_page: 3, per_page: 20, total: 47 },
      },
    });

    const page = await getpayin.products.list({ page: 2 });

    expect(page).toEqual({
      data: [PRODUCT],
      meta: { currentPage: 2, lastPage: 3, perPage: 20, total: 47 },
    });
    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.body).toBeUndefined();
    expect(calls[0]!.headers).not.toHaveProperty('Content-Type');
    expect(new URL(calls[0]!.url).searchParams.get('token')).toBe('pub_token');
  });

  it('percent-encodes a search and a signature so +, / and = survive', async () => {
    const { getpayin, calls } = setup({
      json: {
        success: true,
        data: [],
        meta: { current_page: 1, last_page: 1, per_page: 20, total: 0 },
      },
    });

    await getpayin.products.list({ search: 'a+b/c=d e&f' });

    const raw = calls[0]!.url.split('?')[1]!;
    const params = new URL(calls[0]!.url).searchParams;

    expect(params.get('search')).toBe('a+b/c=d e&f');
    expect(raw).toContain('search=a%2Bb%2Fc%3Dd');
    expect(raw).not.toMatch(/signature_v2=[^&]*[+/=]/);
    expect(params.get('signature_v2')).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses page %s before sending', async (page) => {
    const { getpayin, calls } = setup({ json: {} });

    await expect(getpayin.products.list({ page })).rejects.toBeInstanceOf(GetpayinValidationError);
    expect(calls).toHaveLength(0);
  });

  it('retries a transient failure, because a read is safe to repeat', async () => {
    let attempt = 0;
    const { getpayin, calls } = setup(() => {
      attempt++;

      return attempt === 1
        ? { status: 503, json: { success: false } }
        : {
            json: {
              success: true,
              data: [],
              meta: { current_page: 1, last_page: 1, per_page: 20, total: 0 },
            },
          };
    }, 2);

    await getpayin.products.list();

    expect(calls).toHaveLength(2);
  });
});

describe('products.create', () => {
  it('POSTs a signed JSON body with the price as an integer and maps the product', async () => {
    const { getpayin, calls } = setup({ status: 201, json: { success: true, data: RAW_PRODUCT } });

    const product = await getpayin.products.create({
      name: 'Coffee beans 1 kg',
      price: 12345,
      currency: 'USD',
      images: ['https://cdn.example.com/beans.png'],
      externalReference: 'sku-1001',
    });

    const body = bodyOf(calls[0]!);

    expect(product).toEqual(PRODUCT);
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toBe('https://pay.getpayin.com/api/v2/integration/products');
    expect(body.price).toBe(12345);
    expect(body.images).toEqual(['https://cdn.example.com/beans.png']);
    expect(body.external_reference).toBe('sku-1001');
  });

  it.each([12.5, -1, 1e12, Number.NaN, 123.45])('refuses price %s', async (price) => {
    const { getpayin, calls } = setup({ json: {} });

    await expect(
      getpayin.products.create({ name: 'X', price, currency: 'USD' }),
    ).rejects.toMatchObject({ field: 'price' });
    expect(calls).toHaveLength(0);
  });

  it('refuses more than eight images', async () => {
    const { getpayin } = setup({ json: {} });
    const images = Array.from({ length: 9 }, (_, n) => `https://cdn.example.com/${n}.png`);

    await expect(
      getpayin.products.create({ name: 'X', price: 1, currency: 'USD', images }),
    ).rejects.toMatchObject({ field: 'images' });
  });

  it('throws a 422 with the field errors the server named', async () => {
    const { getpayin } = setup({
      status: 422,
      json: {
        success: false,
        message: 'The given data was invalid.',
        errors: {
          external_reference: [
            'Another product in your company already uses this external_reference.',
          ],
        },
      },
    });

    const error = await getpayin.products
      .create({ name: 'X', price: 1, currency: 'USD', externalReference: 'dup' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinApiError);
    expect((error as GetpayinApiError).status).toBe(422);
    expect((error as GetpayinApiError).errors).toHaveProperty('external_reference');
  });
});

describe('products.retrieve, update and delete', () => {
  it('retrieves one product with its id in the path and signed', async () => {
    const { getpayin, calls } = setup({ json: { success: true, data: RAW_PRODUCT } });

    expect(await getpayin.products.retrieve('6f1c2a9b8d3e4')).toEqual(PRODUCT);
    expect(new URL(calls[0]!.url).pathname).toBe('/api/v2/integration/products/6f1c2a9b8d3e4');
  });

  it('encodes an id that is not path safe', async () => {
    const { getpayin, calls } = setup({ json: { success: true, data: RAW_PRODUCT } });

    await getpayin.products.retrieve('a/b c');

    expect(new URL(calls[0]!.url).pathname).toBe('/api/v2/integration/products/a%2Fb%20c');
  });

  it.each(['', '   '])('refuses a blank id %j so it never addresses the collection', async (id) => {
    const { getpayin, calls } = setup({ json: {} });

    await expect(getpayin.products.delete(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    await expect(getpayin.products.retrieve(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    expect(calls).toHaveLength(0);
  });

  it.each(['.', '..'])('refuses the id %j before sending', async (id) => {
    const { getpayin, calls } = setup({ json: {} });

    await expect(getpayin.products.retrieve(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    await expect(getpayin.products.update(id, { price: 1 })).rejects.toBeInstanceOf(
      GetpayinValidationError,
    );
    await expect(getpayin.products.delete(id)).rejects.toBeInstanceOf(GetpayinValidationError);
    expect(calls).toHaveLength(0);
  });

  it('PATCHes only the fields given', async () => {
    const { getpayin, calls } = setup({ json: { success: true, data: RAW_PRODUCT } });

    await getpayin.products.update('6f1c2a9b8d3e4', { price: 9900 });

    expect(calls[0]!.method).toBe('PATCH');
    expect(Object.keys(bodyOf(calls[0]!)).sort()).toEqual(['price', 'signature_v2', 'token']);
  });

  it('refuses an update that sends no field', async () => {
    const { getpayin, calls } = setup({ json: {} });

    await expect(getpayin.products.update('6f1c2a9b8d3e4', {})).rejects.toMatchObject({
      field: 'fields',
    });
    expect(calls).toHaveLength(0);
  });

  it('DELETEs with the signature in the query and no body', async () => {
    const { getpayin, calls } = setup({ json: { success: true, data: { deleted: true } } });

    expect(await getpayin.products.delete('6f1c2a9b8d3e4')).toEqual({ deleted: true });
    expect(calls[0]!.method).toBe('DELETE');
    expect(calls[0]!.body).toBeUndefined();
    expect(new URL(calls[0]!.url).searchParams.has('signature_v2')).toBe(true);
  });

  it('does not retry a delete after a 5xx', async () => {
    const { getpayin, calls } = setup({ status: 503, json: { success: false } }, 2);

    await expect(getpayin.products.delete('6f1c2a9b8d3e4')).rejects.toBeInstanceOf(
      GetpayinApiError,
    );
    expect(calls).toHaveLength(1);
  });

  it('throws GetpayinNotFoundError on 404 with the server message', async () => {
    const { getpayin } = setup({
      status: 404,
      json: { success: false, data: { message: 'Product not found for this integration.' } },
    });

    const error = await getpayin.products.retrieve('nope').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinNotFoundError);
    expect((error as Error).message).toBe('Product not found for this integration.');
  });

  it('throws GetpayinConflictError on a 409 delete and exposes the message', async () => {
    const { getpayin } = setup({
      status: 409,
      json: { success: false, data: { message: 'This product is on a pay request.' } },
    });

    const error = await getpayin.products.delete('6f1c2a9b8d3e4').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GetpayinConflictError);
    expect((error as Error).message).toBe('This product is on a pay request.');
  });
});

describe('products statistics', () => {
  const range = { from: '2026-05-01', to: '2026-05-31', timezone: 'Africa/Cairo' };

  it('maps stats with a series', async () => {
    const { getpayin } = setup({
      json: {
        success: true,
        data: {
          range,
          products: 12,
          added: 3,
          series: [{ period_start: '2026-05-01', added: 1 }],
        },
      },
    });

    expect(
      await getpayin.products.stats({ from: '2026-05-01', to: '2026-05-31', granularity: 'week' }),
    ).toEqual({
      range,
      products: 12,
      added: 3,
      series: [{ periodStart: '2026-05-01', added: 1 }],
    });
  });

  it('leaves series out when the answer has none', async () => {
    const { getpayin } = setup({
      json: { success: true, data: { range, products: 12, added: 3 } },
    });

    expect(await getpayin.products.stats()).not.toHaveProperty('series');
  });

  it('maps one product stats, quantity with decimals and money in minor units', async () => {
    const { getpayin, calls } = setup({
      json: {
        success: true,
        data: {
          range,
          pay_requests: 4,
          quantity_sold: 7.5,
          revenue: [{ currency: 'USD', amount: 92587 }],
          first_sold_at: '2026-05-02',
          last_sold_at: null,
          series: [
            {
              period_start: '2026-05-01',
              pay_requests: 4,
              quantity_sold: 7.5,
              revenue: [{ currency: 'USD', amount: 92587 }],
            },
          ],
        },
      },
    });

    const stats = await getpayin.products.retrieveStats('6f1c2a9b8d3e4', {
      from: new Date('2026-05-01T00:00:00Z'),
      to: '2026-05-31',
      granularity: 'day',
    });

    expect(new URL(calls[0]!.url).pathname).toBe(
      '/api/v2/integration/products/6f1c2a9b8d3e4/stats',
    );
    expect(new URL(calls[0]!.url).searchParams.get('from')).toBe('2026-05-01');
    expect(stats).toEqual({
      range,
      payRequests: 4,
      quantitySold: 7.5,
      revenue: [{ currency: 'USD', amount: 92587 }],
      firstSoldAt: '2026-05-02',
      lastSoldAt: null,
      series: [
        {
          periodStart: '2026-05-01',
          payRequests: 4,
          quantitySold: 7.5,
          revenue: [{ currency: 'USD', amount: 92587 }],
        },
      ],
    });
  });

  it('maps the top list with each product in full', async () => {
    const { getpayin } = setup({
      json: {
        success: true,
        data: {
          range,
          limit: 10,
          products: [
            { product: RAW_PRODUCT, quantity_sold: 3, revenue: [{ currency: 'USD', amount: 100 }] },
          ],
        },
      },
    });

    expect(await getpayin.products.top({ limit: 10 })).toEqual({
      range,
      limit: 10,
      products: [
        { product: PRODUCT, quantitySold: 3, revenue: [{ currency: 'USD', amount: 100 }] },
      ],
    });
  });

  it.each([0, 11, 2.5])('refuses limit %s', async (limit) => {
    const { getpayin, calls } = setup({ json: {} });

    await expect(getpayin.products.top({ limit })).rejects.toMatchObject({ field: 'limit' });
    expect(calls).toHaveLength(0);
  });

  it('refuses an invalid Date', async () => {
    const { getpayin } = setup({ json: {} });

    await expect(getpayin.products.stats({ from: new Date('nope') })).rejects.toMatchObject({
      field: 'from',
    });
  });
});
