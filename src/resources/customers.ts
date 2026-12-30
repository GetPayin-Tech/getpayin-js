import type { ResolvedConfig } from '../config';
import { GetpayinValidationError } from '../errors';
import { RecordClient } from '../internal/record-client';
import { mapMoney, mapPage, mapRange, mapSeries } from '../internal/record-wire';
import type { RawMoney, RawRange } from '../internal/record-wire';
import type {
  CreateCustomerParams,
  Customer,
  CustomersStats,
  CustomerStats,
  DeleteResult,
  ListParams,
  Page,
  StatsParams,
  TopCustomers,
  TopParams,
  UpdateCustomerParams,
} from '../record-types';
import type { RequestOverrides } from '../types';

interface RawCustomer {
  id: string;
  display_name: string | null;
  first_name: string | null;
  last_name: string | null;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  vat_number: string | null;
  currency: string | null;
  external_reference: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface RawCustomersStats {
  range: RawRange;
  customers: number;
  added: number;
  paying: number;
  series?: { period_start: string; added: number; paying: number }[];
}

interface RawCustomerStats {
  range: RawRange;
  payments_count: number;
  paid: RawMoney[];
  refunded: RawMoney[];
  last_payment_at: string | null;
  open_pay_requests: number;
  series?: {
    period_start: string;
    payments_count: number;
    paid: RawMoney[];
    refunded: RawMoney[];
  }[];
}

interface RawTopCustomers {
  range: RawRange;
  limit: number;
  customers: { customer: RawCustomer; payments_count: number; paid: RawMoney[] }[];
}

/**
 * Your saved customers: list, create, retrieve, update and delete them, and read
 * their payment statistics. Every call is signed with version 2 only, so the
 * integration must send `signature_v2`, which this SDK always does.
 *
 * A customer that does not exist for your integration throws
 * {@link GetpayinNotFoundError}. A delete is refused with
 * {@link GetpayinConflictError} while the customer has pay requests. A rejected
 * field, an email another customer already has (deleted customers count), or an
 * `external_reference` another customer already has, is a 422
 * {@link GetpayinApiError} whose `errors` name the field.
 *
 * Start a payment for a customer by passing its `id` as `customerId` to
 * `invoices.create`.
 */
export class Customers {
  private readonly records: RecordClient;

  constructor(config: ResolvedConfig) {
    this.records = new RecordClient(config, { collection: 'customers', route: 'customer' });
  }

  /**
   * List customers, 20 to a page, oldest first (`GET /api/v2/integration/customers`).
   * `meta` carries the paging details.
   */
  async list(
    params?: ListParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<Page<Customer>> {
    const answer = await this.records.list<RawCustomer>(params, overrides);

    return mapPage(answer, toCustomer);
  }

  /**
   * Create a customer (`POST /api/v2/integration/customers`).
   *
   * Pass `idempotencyKey` to make a retry of your own safe: the same key with the
   * same request returns the first customer, and with a different request it is
   * refused with {@link GetpayinIdempotencyKeyError}. Without one the SDK makes a
   * key for the call and reuses it when it retries after a timeout or a 5xx.
   */
  async create(params: CreateCustomerParams, overrides?: RequestOverrides): Promise<Customer> {
    return toCustomer(await this.records.create<RawCustomer>(writeFields(params), overrides));
  }

  /** Read one customer (`GET /api/v2/integration/customers/{id}`). */
  async retrieve(id: string, overrides?: Pick<RequestOverrides, 'signal'>): Promise<Customer> {
    return toCustomer(await this.records.retrieve<RawCustomer>(id, overrides));
  }

  /**
   * Change some fields of a customer (`PATCH /api/v2/integration/customers/{id}`).
   * Send at least one; the others keep their values.
   */
  async update(
    id: string,
    params: UpdateCustomerParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<Customer> {
    const fields = writeFields(params);

    if (Object.keys(fields).length === 0) {
      throw new GetpayinValidationError(
        'Send at least one of displayName, firstName, lastName, contactName, email, phone, website, vatNumber, currency or externalReference.',
        'fields',
      );
    }

    return toCustomer(await this.records.update<RawCustomer>(id, fields, overrides));
  }

  /**
   * Delete a customer (`DELETE /api/v2/integration/customers/{id}`). Refused with
   * a 409 while the customer has pay requests.
   */
  async delete(id: string, overrides?: Pick<RequestOverrides, 'signal'>): Promise<DeleteResult> {
    const data = await this.records.remove<{ deleted: boolean }>(id, overrides);

    return { deleted: data.deleted === true };
  }

  /**
   * How many customers you have, how many were added in the range and how many
   * of them paid in it; with `granularity`, the same for each period
   * (`GET /api/v2/integration/customers/stats`).
   */
  async stats(
    params?: StatsParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<CustomersStats> {
    const data = await this.records.stats<RawCustomersStats>(params, overrides);
    const series = mapSeries(data.series, (entry) => ({
      periodStart: entry.period_start,
      added: entry.added,
      paying: entry.paying,
    }));

    return {
      range: mapRange(data.range),
      customers: data.customers,
      added: data.added,
      paying: data.paying,
      ...(series === undefined ? {} : { series }),
    };
  }

  /**
   * The payments of one customer over the range: how many, what was paid and
   * refunded per currency in minor units, the last payment day and the pay
   * requests still open (`GET /api/v2/integration/customers/{id}/stats`).
   */
  async retrieveStats(
    id: string,
    params?: StatsParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<CustomerStats> {
    const data = await this.records.statsOf<RawCustomerStats>(id, params, overrides);
    const series = mapSeries(data.series, (entry) => ({
      periodStart: entry.period_start,
      paymentsCount: entry.payments_count,
      paid: mapMoney(entry.paid),
      refunded: mapMoney(entry.refunded),
    }));

    return {
      range: mapRange(data.range),
      paymentsCount: data.payments_count,
      paid: mapMoney(data.paid),
      refunded: mapMoney(data.refunded),
      lastPaymentAt: data.last_payment_at ?? null,
      openPayRequests: data.open_pay_requests,
      ...(series === undefined ? {} : { series }),
    };
  }

  /**
   * Your customers with the most received payments over the range
   * (`GET /api/v2/integration/customers/top`). `limit` is 1 to 10, default 10.
   */
  async top(
    params?: TopParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<TopCustomers> {
    const data = await this.records.top<RawTopCustomers>(params, overrides);

    return {
      range: mapRange(data.range),
      limit: data.limit,
      customers: data.customers.map((entry) => ({
        customer: toCustomer(entry.customer),
        paymentsCount: entry.payments_count,
        paid: mapMoney(entry.paid),
      })),
    };
  }
}

function writeFields(params: UpdateCustomerParams): Record<string, string> {
  const fields: Record<string, string | undefined> = {
    display_name: params.displayName,
    first_name: params.firstName,
    last_name: params.lastName,
    contact_name: params.contactName,
    email: params.email,
    phone: params.phone,
    website: params.website,
    vat_number: params.vatNumber,
    currency: params.currency,
    external_reference: params.externalReference,
  };

  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null),
  ) as Record<string, string>;
}

function toCustomer(raw: RawCustomer): Customer {
  return {
    id: raw.id,
    displayName: raw.display_name ?? null,
    firstName: raw.first_name ?? null,
    lastName: raw.last_name ?? null,
    contactName: raw.contact_name ?? null,
    email: raw.email ?? null,
    phone: raw.phone ?? null,
    website: raw.website ?? null,
    vatNumber: raw.vat_number ?? null,
    currency: raw.currency ?? null,
    externalReference: raw.external_reference ?? null,
    createdAt: raw.created_at ?? null,
    updatedAt: raw.updated_at ?? null,
  };
}
