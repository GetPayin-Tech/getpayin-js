import type { ResolvedConfig } from '../config';
import { GetpayinValidationError } from '../errors';
import { RecordClient } from '../internal/record-client';
import { mapMoney, mapPage, mapRange, mapSeries } from '../internal/record-wire';
import type { RawMoney, RawRange } from '../internal/record-wire';
import type {
  CreateProductParams,
  DeleteResult,
  ListParams,
  Page,
  Product,
  ProductStats,
  ProductsStats,
  StatsParams,
  TopParams,
  TopProducts,
  UpdateProductParams,
} from '../record-types';
import type { RequestOverrides } from '../types';

interface RawProduct {
  id: string;
  name: string;
  description: string | null;
  price: number;
  currency: string | null;
  unit: string | null;
  images: string[] | null;
  external_reference: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface RawProductsStats {
  range: RawRange;
  products: number;
  added: number;
  series?: { period_start: string; added: number }[];
}

interface RawProductStats {
  range: RawRange;
  pay_requests: number;
  quantity_sold: number;
  revenue: RawMoney[];
  first_sold_at: string | null;
  last_sold_at: string | null;
  series?: {
    period_start: string;
    pay_requests: number;
    quantity_sold: number;
    revenue: RawMoney[];
  }[];
}

interface RawTopProducts {
  range: RawRange;
  limit: number;
  products: { product: RawProduct; quantity_sold: number; revenue: RawMoney[] }[];
}

const MAX_PRODUCT_PRICE = 999_999_999_999;
const MAX_IMAGES = 8;

/**
 * Your saved products: list, create, retrieve, update and delete them, and read
 * their sales statistics. Every call is signed with version 2 only, so the
 * integration must send `signature_v2`, which this SDK always does.
 *
 * A product that does not exist for your integration throws
 * {@link GetpayinNotFoundError}. A delete is refused with
 * {@link GetpayinConflictError} while a pay request or an estimate still uses the
 * product. A rejected field, or an `external_reference` another product already
 * has, is a 422 {@link GetpayinApiError} whose `errors` name the field.
 *
 * Charge a product by passing its `id` in the `items` of a payment.
 */
export class Products {
  private readonly records: RecordClient;

  constructor(config: ResolvedConfig) {
    this.records = new RecordClient(config, { collection: 'products', route: 'product' });
  }

  /**
   * List products, 20 to a page, oldest first (`GET /api/v2/integration/products`).
   * `meta` carries the paging details.
   */
  async list(
    params?: ListParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<Page<Product>> {
    const answer = await this.records.list<RawProduct>(params, overrides);

    return mapPage(answer, toProduct);
  }

  /**
   * Create a product (`POST /api/v2/integration/products`). `price` is an integer
   * in hundredths of the major unit: `12345` is 123.45, and it is never converted.
   *
   * Pass `idempotencyKey` to make a retry of your own safe: the same key with the
   * same request returns the first product, and with a different request it is
   * refused with {@link GetpayinIdempotencyKeyError}. Without one the SDK makes a
   * key for the call and reuses it when it retries after a timeout or a 5xx.
   */
  async create(params: CreateProductParams, overrides?: RequestOverrides): Promise<Product> {
    assertPrice(params.price);
    assertImages(params.images);

    return toProduct(await this.records.create<RawProduct>(writeFields(params), overrides));
  }

  /** Read one product (`GET /api/v2/integration/products/{id}`). */
  async retrieve(id: string, overrides?: Pick<RequestOverrides, 'signal'>): Promise<Product> {
    return toProduct(await this.records.retrieve<RawProduct>(id, overrides));
  }

  /**
   * Change some fields of a product (`PATCH /api/v2/integration/products/{id}`).
   * Send at least one; the others keep their values.
   */
  async update(
    id: string,
    params: UpdateProductParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<Product> {
    const fields = writeFields(params);

    if (Object.keys(fields).length === 0) {
      throw new GetpayinValidationError(
        'Send at least one of name, price, currency, description, unit, images or externalReference.',
        'fields',
      );
    }

    if (params.price !== undefined) {
      assertPrice(params.price);
    }

    assertImages(params.images);

    return toProduct(await this.records.update<RawProduct>(id, fields, overrides));
  }

  /**
   * Delete a product (`DELETE /api/v2/integration/products/{id}`). Refused with a
   * 409 while a pay request or an estimate uses it.
   */
  async delete(id: string, overrides?: Pick<RequestOverrides, 'signal'>): Promise<DeleteResult> {
    const data = await this.records.remove<{ deleted: boolean }>(id, overrides);

    return { deleted: data.deleted === true };
  }

  /**
   * How many products you have and how many were added in the range; with
   * `granularity`, the number added in each period
   * (`GET /api/v2/integration/products/stats`).
   */
  async stats(
    params?: StatsParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<ProductsStats> {
    const data = await this.records.stats<RawProductsStats>(params, overrides);

    return {
      range: mapRange(data.range),
      products: data.products,
      added: data.added,
      ...optionalSeries(
        mapSeries(data.series, (entry) => ({
          periodStart: entry.period_start,
          added: entry.added,
        })),
      ),
    };
  }

  /**
   * The sales of one product over the range: pay requests, quantity sold (which
   * can have decimals), revenue per currency in minor units, and the first and
   * last sale day (`GET /api/v2/integration/products/{id}/stats`).
   */
  async retrieveStats(
    id: string,
    params?: StatsParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<ProductStats> {
    const data = await this.records.statsOf<RawProductStats>(id, params, overrides);

    return {
      range: mapRange(data.range),
      payRequests: data.pay_requests,
      quantitySold: data.quantity_sold,
      revenue: mapMoney(data.revenue),
      firstSoldAt: data.first_sold_at ?? null,
      lastSoldAt: data.last_sold_at ?? null,
      ...optionalSeries(
        mapSeries(data.series, (entry) => ({
          periodStart: entry.period_start,
          payRequests: entry.pay_requests,
          quantitySold: entry.quantity_sold,
          revenue: mapMoney(entry.revenue),
        })),
      ),
    };
  }

  /**
   * Your best selling products over the range, most units first
   * (`GET /api/v2/integration/products/top`). `limit` is 1 to 10, default 10.
   */
  async top(
    params?: TopParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<TopProducts> {
    const data = await this.records.top<RawTopProducts>(params, overrides);

    return {
      range: mapRange(data.range),
      limit: data.limit,
      products: data.products.map((entry) => ({
        product: toProduct(entry.product),
        quantitySold: entry.quantity_sold,
        revenue: mapMoney(entry.revenue),
      })),
    };
  }
}

function optionalSeries<T>(series: T[] | undefined): { series?: T[] } {
  return series === undefined ? {} : { series };
}

function writeFields(params: UpdateProductParams): Record<string, string | number | string[]> {
  const fields: Record<string, string | number | string[] | undefined> = {
    name: params.name,
    price: params.price,
    currency: params.currency,
    description: params.description,
    unit: params.unit,
    images: params.images,
    external_reference: params.externalReference,
  };

  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null),
  ) as Record<string, string | number | string[]>;
}

function assertPrice(price: number): void {
  if (!Number.isSafeInteger(price) || price < 0 || price > MAX_PRODUCT_PRICE) {
    throw new GetpayinValidationError(
      `\`price\` must be a whole number of hundredths of the major unit from 0 to ${MAX_PRODUCT_PRICE}; 12345 is 123.45.`,
      'price',
    );
  }
}

function assertImages(images: string[] | undefined): void {
  if (images !== undefined && images.length > MAX_IMAGES) {
    throw new GetpayinValidationError(`A product carries at most ${MAX_IMAGES} images.`, 'images');
  }
}

function toProduct(raw: RawProduct): Product {
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description ?? null,
    price: raw.price,
    currency: raw.currency ?? null,
    unit: raw.unit ?? null,
    images: raw.images ?? [],
    externalReference: raw.external_reference ?? null,
    createdAt: raw.created_at ?? null,
    updatedAt: raw.updated_at ?? null,
  };
}
