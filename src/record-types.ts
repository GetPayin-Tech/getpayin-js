import type { CurrencyCode } from './types';

/**
 * A calendar day for a statistics range: `YYYY-MM-DD`, or a `Date`, which is read
 * as its UTC calendar day. The server reads the day in the company's time zone.
 */
export type StatsDay = string | Date;

export type StatsGranularity = 'day' | 'week' | 'month';

/**
 * Parameters for a list call. `page` starts at 1 and a page holds 20 records,
 * oldest first. `search` is a partial match (a product's name; a customer's
 * display name, email or phone). `externalReference` is an exact match.
 */
export interface ListParams {
  page?: number;
  search?: string;
  externalReference?: string;
}

/**
 * Parameters for a statistics call. `from` and `to` are inclusive days.
 * `granularity` adds a `series` to the answer and needs both days, at most 366
 * days apart.
 */
export interface StatsParams {
  from?: StatsDay;
  to?: StatsDay;
  granularity?: StatsGranularity;
}

/** Parameters for a top list: `limit` is 1 to 10 and defaults to 10. */
export interface TopParams {
  from?: StatsDay;
  to?: StatsDay;
  limit?: number;
}

/** The paging details of a list answer. */
export interface PageMeta {
  currentPage: number;
  lastPage: number;
  perPage: number;
  total: number;
}

/** One page of records, with the paging details. */
export interface Page<T> {
  data: T[];
  meta: PageMeta;
}

/** An amount in one currency, in minor units, so `12345` is 123.45. */
export interface Money {
  currency: string;
  amount: number;
}

/** The range a statistics answer covers; `from` and `to` are null when not sent. */
export interface StatsRange {
  from: string | null;
  to: string | null;
  timezone: string;
}

/** The answer of `delete`. */
export interface DeleteResult {
  deleted: boolean;
}

/**
 * Parameters for `products.create`. `price` is an integer in hundredths of the major
 * unit (`12345` is 123.45), 0 to 999999999999. `unit` is the name of one of your units, in any
 * case; an unknown one is refused. `images` is up to 8 HTTPS URLs. `externalReference`
 * is your own id, unique among your products.
 */
export interface CreateProductParams {
  name: string;
  price: number;
  currency: CurrencyCode;
  description?: string;
  unit?: string;
  images?: string[];
  externalReference?: string;
}

/**
 * Parameters for `products.update`: any of the create fields, and at least one.
 * A field left out keeps its value. Send `description`, `unit` or
 * `externalReference` as an empty string to clear it, and `images: []` to clear
 * the images; a list replaces the whole list.
 */
export type UpdateProductParams = Partial<CreateProductParams>;

export interface Product {
  id: string;
  name: string;
  description: string | null;
  price: number;
  currency: string | null;
  unit: string | null;
  images: string[];
  externalReference: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ProductsStatsSeriesEntry {
  periodStart: string;
  added: number;
}

export interface ProductsStats {
  range: StatsRange;
  products: number;
  added: number;
  series?: ProductsStatsSeriesEntry[];
}

export interface ProductStatsSeriesEntry {
  periodStart: string;
  payRequests: number;
  quantitySold: number;
  revenue: Money[];
}

export interface ProductStats {
  range: StatsRange;
  payRequests: number;
  quantitySold: number;
  revenue: Money[];
  firstSoldAt: string | null;
  lastSoldAt: string | null;
  series?: ProductStatsSeriesEntry[];
}

export interface TopProductEntry {
  product: Product;
  quantitySold: number;
  revenue: Money[];
}

export interface TopProducts {
  range: StatsRange;
  limit: number;
  products: TopProductEntry[];
}

/**
 * Parameters for `customers.create`. `firstName` and `lastName` hold letters and
 * spaces only, 95 characters at most. `displayName` defaults to the two names.
 * `email` may belong to one customer of yours, deleted customers included.
 * `currency` defaults to your account currency. `externalReference` is your own
 * id, unique among your customers.
 */
export interface CreateCustomerParams {
  firstName: string;
  lastName: string;
  displayName?: string;
  contactName?: string;
  email?: string;
  phone?: string;
  website?: string;
  vatNumber?: string;
  currency?: CurrencyCode;
  externalReference?: string;
}

/**
 * Parameters for `customers.update`: any of the create fields, and at least one.
 * A field left out keeps its value; send an optional field as an empty string to
 * clear it. An empty `displayName` or `currency` is ignored.
 */
export type UpdateCustomerParams = Partial<CreateCustomerParams>;

export interface Customer {
  id: string;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  vatNumber: string | null;
  currency: string | null;
  externalReference: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CustomersStatsSeriesEntry {
  periodStart: string;
  added: number;
  paying: number;
}

export interface CustomersStats {
  range: StatsRange;
  customers: number;
  added: number;
  paying: number;
  series?: CustomersStatsSeriesEntry[];
}

export interface CustomerStatsSeriesEntry {
  periodStart: string;
  paymentsCount: number;
  paid: Money[];
  refunded: Money[];
}

export interface CustomerStats {
  range: StatsRange;
  paymentsCount: number;
  paid: Money[];
  refunded: Money[];
  lastPaymentAt: string | null;
  openPayRequests: number;
  series?: CustomerStatsSeriesEntry[];
}

export interface TopCustomerEntry {
  customer: Customer;
  paymentsCount: number;
  paid: Money[];
}

export interface TopCustomers {
  range: StatsRange;
  limit: number;
  customers: TopCustomerEntry[];
}
