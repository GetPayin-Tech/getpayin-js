import { randomUUID } from 'node:crypto';
import type { ResolvedConfig } from '../config';
import { GetpayinValidationError } from '../errors';
import { execute } from '../http';
import type { ListParams, StatsDay, StatsParams, TopParams } from '../record-types';
import type { RequestOverrides } from '../types';
import { signedJsonBody, signedQuery } from './record-request';
import type { SignableValue } from './sign-request';

/** The names a record family (products or customers) goes by on the wire. */
export interface RecordNames {
  /** The path segment: `products`. */
  collection: string;
  /** The route parameter, signed with the id from the URL: `product`. */
  route: string;
}

export interface RawPageMeta {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
}

export interface RawListAnswer<T> {
  data: T[];
  meta: RawPageMeta;
}

type Signal = Pick<RequestOverrides, 'signal'>;

/**
 * The signed calls the products and customers resources share. Both families
 * sign with version 2 only, name their routes the same way, and differ in the
 * fields they take and the records they return, which the resource decides.
 *
 * GET and DELETE carry the token and signature in the query string; POST and
 * PATCH carry them in the JSON body. A call that names one record signs its id,
 * as given, under the route parameter's name.
 */
export class RecordClient {
  constructor(
    private readonly config: ResolvedConfig,
    private readonly names: RecordNames,
  ) {}

  async list<T>(params: ListParams | undefined, overrides?: Signal): Promise<RawListAnswer<T>> {
    assertPage(params?.page);

    const query = signedQuery(
      this.operation('index'),
      {
        page: params?.page,
        search: params?.search,
        external_reference: params?.externalReference,
      },
      params?.page === undefined ? { page: '1' } : {},
      this.config.publicToken,
      this.config.hashToken,
    );

    return execute<RawListAnswer<T>>(this.config, {
      method: 'GET',
      path: this.path(),
      query,
      signal: overrides?.signal,
      envelope: true,
    });
  }

  /**
   * Create a record. Every create carries an `Idempotency-Key`: the caller's, or
   * one made here when the caller gave none or a blank one. The key is chosen
   * once per call and the HTTP layer sends the same one on every retry, so a
   * create that timed out and is repeated returns the first record instead of
   * making a second. It also makes the call safe for the SDK to retry.
   */
  async create<T>(
    fields: Readonly<Record<string, SignableValue>>,
    overrides?: RequestOverrides,
  ): Promise<T> {
    const given = overrides?.idempotencyKey;
    const idempotencyKey = given !== undefined && given.trim() !== '' ? given : randomUUID();

    return execute<T>(this.config, {
      method: 'POST',
      path: this.path(),
      body: signedJsonBody(
        this.operation('store'),
        fields,
        {},
        this.config.publicToken,
        this.config.hashToken,
      ),
      idempotencyKey,
      signal: overrides?.signal,
    });
  }

  async retrieve<T>(id: string, overrides?: Signal): Promise<T> {
    return execute<T>(this.config, {
      method: 'GET',
      path: this.path(id),
      query: this.query('show', {}, id),
      signal: overrides?.signal,
    });
  }

  async update<T>(
    id: string,
    fields: Readonly<Record<string, SignableValue>>,
    overrides?: Signal,
  ): Promise<T> {
    return execute<T>(this.config, {
      method: 'PATCH',
      path: this.path(id),
      body: signedJsonBody(
        this.operation('update'),
        fields,
        { [this.names.route]: id },
        this.config.publicToken,
        this.config.hashToken,
      ),
      signal: overrides?.signal,
    });
  }

  async remove<T>(id: string, overrides?: Signal): Promise<T> {
    return execute<T>(this.config, {
      method: 'DELETE',
      path: this.path(id),
      query: this.query('destroy', {}, id),
      signal: overrides?.signal,
    });
  }

  async stats<T>(params: StatsParams | undefined, overrides?: Signal): Promise<T> {
    return execute<T>(this.config, {
      method: 'GET',
      path: this.path('stats'),
      query: this.query('stats', statsFields(params)),
      signal: overrides?.signal,
    });
  }

  async statsOf<T>(id: string, params: StatsParams | undefined, overrides?: Signal): Promise<T> {
    return execute<T>(this.config, {
      method: 'GET',
      path: `${this.path(id)}/stats`,
      query: this.query(`${this.names.route}-stats`, statsFields(params), id),
      signal: overrides?.signal,
    });
  }

  async top<T>(params: TopParams | undefined, overrides?: Signal): Promise<T> {
    assertLimit(params?.limit);

    return execute<T>(this.config, {
      method: 'GET',
      path: this.path('top'),
      query: this.query('top', {
        from: formatDay(params?.from, 'from'),
        to: formatDay(params?.to, 'to'),
        limit: params?.limit,
      }),
      signal: overrides?.signal,
    });
  }

  private query(
    action: string,
    fields: Readonly<Record<string, SignableValue>>,
    id?: string,
  ): Record<string, string> {
    return signedQuery(
      this.operation(action),
      fields,
      id === undefined ? {} : { [this.names.route]: id },
      this.config.publicToken,
      this.config.hashToken,
    );
  }

  private operation(action: string): string {
    return `integration.v2.${this.names.collection}.${action}`;
  }

  /**
   * The path of the collection, or of one record when an id is given. A blank id,
   * or an id that is `.` or `..`, is refused here, before anything is sent.
   */
  private path(id?: string): string {
    const base = `/api/v2/integration/${this.names.collection}`;

    if (id === undefined) {
      return base;
    }

    if (typeof id !== 'string' || id.trim() === '') {
      throw new GetpayinValidationError(
        `The ${this.names.route} id is required and must be a non-empty string.`,
        'id',
      );
    }

    if (id === '.' || id === '..') {
      throw new GetpayinValidationError(
        `The ${this.names.route} id must not be "." or "..".`,
        'id',
      );
    }

    return `${base}/${encodeURIComponent(id)}`;
  }
}

function statsFields(params: StatsParams | undefined): Record<string, SignableValue> {
  return {
    from: formatDay(params?.from, 'from'),
    to: formatDay(params?.to, 'to'),
    granularity: params?.granularity,
  };
}

/**
 * A day as `YYYY-MM-DD`. A string is passed on as given (the server checks the
 * format); a `Date` is read as its UTC calendar day.
 */
function formatDay(value: StatsDay | undefined, field: string): string | undefined {
  if (value === undefined || typeof value === 'string') {
    return value;
  }

  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new GetpayinValidationError(`\`${field}\` must be a valid date.`, field);
  }

  return value.toISOString().slice(0, 10);
}

function assertPage(page: number | undefined): void {
  if (page !== undefined && (!Number.isInteger(page) || page < 1)) {
    throw new GetpayinValidationError('`page` must be a whole number of 1 or more.', 'page');
  }
}

function assertLimit(limit: number | undefined): void {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 10)) {
    throw new GetpayinValidationError('`limit` must be a whole number from 1 to 10.', 'limit');
  }
}
