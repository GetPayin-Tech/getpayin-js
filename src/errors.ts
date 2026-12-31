/**
 * Base class for every error thrown by the SDK. Catch this to handle any
 * GetPayin failure generically, or narrow to a subclass for specific handling.
 */
export class GetpayinError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'GetpayinError';
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when the client is constructed with missing or invalid configuration
 * (e.g. an empty public/hash token, or no `fetch` implementation available).
 */
export class GetpayinConfigError extends GetpayinError {
  constructor(message: string) {
    super(message);
    this.name = 'GetpayinConfigError';
  }
}

/**
 * Thrown when the API responds with a non-success envelope
 * (`{ success: false }`) or a non-2xx status. Carries the HTTP `status`, the
 * server-provided field `errors` (keyed by field), and the `raw` response body
 * (parsed, or the raw text if it was not valid JSON) for inspection.
 *
 * Use `isIdempotencyConflict` (409), `isNotFound` (404), `isIdempotencyKeyRejected`
 * (422 under `idempotency_key`) and `isForbidden` (403, e.g. a product such as
 * card tokenization or recurring payments is not enabled for the account) to
 * branch on the common cases without matching on status codes. Those statuses
 * are also thrown as {@link GetpayinNotFoundError}, {@link GetpayinConflictError}
 * and {@link GetpayinIdempotencyKeyError}, which are still `GetpayinApiError`s;
 * `message` always carries the server's own explanation.
 */
export class GetpayinApiError extends GetpayinError {
  readonly status: number;

  readonly errors?: Record<string, unknown>;

  readonly raw: unknown;

  /**
   * How long the server asked us to wait before retrying, in milliseconds,
   * parsed from the `Retry-After` response header (present on 429s). The SDK
   * already honors this for replay-safe requests; it is exposed so callers can
   * schedule their own retry of a request the SDK will not replay on its own.
   */
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    params: {
      status: number;
      errors?: Record<string, unknown>;
      raw?: unknown;
      retryAfterMs?: number;
    },
  ) {
    super(message);
    this.name = 'GetpayinApiError';
    this.status = params.status;
    this.errors = params.errors;
    this.raw = params.raw;
    this.retryAfterMs = params.retryAfterMs;
  }

  /**
   * True when the API answered 409: a refund or recurring request that reused a
   * key or reference with different terms, or a delete refused because the
   * record is still in use. `message` says which.
   */
  get isIdempotencyConflict(): boolean {
    return this.status === 409;
  }

  /** True when the API could not find what the request named (HTTP 404). */
  get isNotFound(): boolean {
    return this.status === 404;
  }

  /**
   * True when the API refused the `Idempotency-Key` (HTTP 422 with an error under
   * `idempotency_key`): the key was already used for a different request, it is
   * longer than 64 characters, or the record it created was deleted since. Send
   * a new key for a new request.
   */
  get isIdempotencyKeyRejected(): boolean {
    return this.status === 422 && this.errors !== undefined && 'idempotency_key' in this.errors;
  }

  /**
   * True when the request was rate limited (HTTP 429). Every v2 integration
   * route is rate limited server-side, so this is an expected condition under
   * burst traffic — check {@link retryAfterMs} for the server's backoff hint.
   */
  get isRateLimited(): boolean {
    return this.status === 429;
  }

  /**
   * True when the API forbade the request (HTTP 403) — typically because the
   * relevant product (e.g. card tokenization or recurring payments) is not
   * enabled for the integration's account.
   */
  get isForbidden(): boolean {
    return this.status === 403;
  }
}

/**
 * Thrown when the API answers 404: what the request named does not exist for
 * this integration. `message` is the server's explanation.
 */
export class GetpayinNotFoundError extends GetpayinApiError {
  constructor(message: string, params: ConstructorParameters<typeof GetpayinApiError>[1]) {
    super(message, params);
    this.name = 'GetpayinNotFoundError';
  }
}

/**
 * Thrown when the API answers 409. A refund or a recurring request answers 409
 * when its key or reference was already used with different terms; a delete
 * answers 409 while the record is still in use. `message` is the server's
 * explanation, so show it to whoever can act on it.
 */
export class GetpayinConflictError extends GetpayinApiError {
  constructor(message: string, params: ConstructorParameters<typeof GetpayinApiError>[1]) {
    super(message, params);
    this.name = 'GetpayinConflictError';
  }
}

/**
 * Thrown when the API refuses the `Idempotency-Key` with 422 under
 * `idempotency_key`. Depending on the integration, a payment (`invoices.create`,
 * `cards.charge`, `vcc.charge`) answers a reused key with a different request
 * this way, where an older integration instead gets the first payment back.
 * Products and customers always refuse it. The same refusal covers a key longer
 * than 64 characters and a key whose record was deleted since.
 *
 * `message` is the server's sentence about the key. Nothing was charged: send a
 * new key for a new request, or the same key with the same request to read the
 * first result again.
 */
export class GetpayinIdempotencyKeyError extends GetpayinApiError {
  constructor(message: string, params: ConstructorParameters<typeof GetpayinApiError>[1]) {
    super(message, params);
    this.name = 'GetpayinIdempotencyKeyError';
  }
}

/**
 * Thrown when the SDK cannot tell whether a write took effect. It is the parent
 * of {@link GetpayinChargeUnconfirmedError} and
 * {@link GetpayinChargeAlreadySubmittedError}, and is thrown itself, with the
 * real status, when `settle`, `void`, `reverseAuthorization` or `refund` gets a
 * 2xx answer that is not a JSON object holding a `data` object, has
 * `success: false`, or has a `data` object missing a field the server always
 * sends. The request may have been applied.
 *
 * Check the invoice with `payments.checkStatus` or wait for its webhook before
 * you send the request again. The SDK never retries any error in this family.
 *
 * It does not cover every unknown outcome. A timeout or a cut-off body on a write
 * that was not retried (no key, retries used up, or settle, void and reverse) is
 * a {@link GetpayinConnectionError}, and a 5xx on such a write is a plain
 * {@link GetpayinApiError}. The request may have been applied in both cases, so
 * check `payments.checkStatus` or wait for the webhook before you send it again,
 * unless you resend a keyed call with the same key.
 */
export class GetpayinOutcomeUnknownError extends GetpayinApiError {
  constructor(message: string, params: ConstructorParameters<typeof GetpayinApiError>[1]) {
    super(message, params);
    this.name = 'GetpayinOutcomeUnknownError';
  }
}

/**
 * Thrown when a charge is answered with 422 "This charge was already submitted
 * with the same idempotency key." and no field errors. A first attempt under
 * this key was recorded, usually because an earlier attempt timed out or its
 * answer was lost. A `vcc.charge` sent without a key gets it too when it repeats
 * the same card, amount, currency and purpose shortly after an earlier one. It is not a decline: that attempt
 * may still be running, or waiting for the payer, and may yet succeed.
 *
 * Treat the outcome as unknown. Check the payment against your own records or
 * wait for its webhook before you charge again, and use a new key for a new
 * charge. The SDK never retries this answer.
 */
export class GetpayinChargeAlreadySubmittedError extends GetpayinOutcomeUnknownError {
  constructor(message: string, params: ConstructorParameters<typeof GetpayinApiError>[1]) {
    super(message, params);
    this.name = 'GetpayinChargeAlreadySubmittedError';
  }
}

/**
 * Thrown when `vcc.charge` is answered with 422 `charge_unconfirmed`
 * (`unconfirmed: true`). The bank never answered, or an earlier attempt for the
 * same card and amount is still unanswered, so the card may already have been
 * charged. It is not a decline. It is also thrown, with the real status, when
 * `cards.charge`, `cards.completeAuthentication` or `vcc.charge` gets a 2xx
 * answer that is not a JSON object holding a `data` object, has `success: false`,
 * or has a `data` object missing a field the server always sends, and when
 * `cards.completeAuthentication` or `vcc.charge` gets a 202.
 *
 * Treat the outcome as unknown. Check the payment against your own records or
 * wait for its webhook before you charge again. The SDK never retries this
 * answer.
 */
export class GetpayinChargeUnconfirmedError extends GetpayinOutcomeUnknownError {
  constructor(message: string, params: ConstructorParameters<typeof GetpayinApiError>[1]) {
    super(message, params);
    this.name = 'GetpayinChargeUnconfirmedError';
  }
}

/**
 * Thrown by `webhooks.verify()` and `returnLinks.verify()` when a signature is
 * missing or does not match the value recomputed from the `hashToken`. A webhook
 * body that is not a JSON object, or not valid JSON, throws it too.
 */
export class GetpayinSignatureError extends GetpayinError {
  constructor(message = 'Webhook signature verification failed.', options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GetpayinSignatureError';
  }
}

/**
 * Thrown when the request did not complete: a network failure, DNS error, or the
 * configured timeout elapsing before the server replied, or a body that could not
 * be read to the end.
 *
 * `status` is set only when the response headers arrived and the request then
 * failed (the body was cut off, stalled past the timeout, or you aborted the
 * request after the headers arrived): it is the HTTP status the server sent, and
 * the message names it. The body was never read, so the status may be a
 * success on a write that took effect. With no response at all, `status` is
 * undefined.
 */
export class GetpayinConnectionError extends GetpayinError {
  readonly status?: number;

  constructor(message: string, options?: { cause?: unknown; status?: number }) {
    super(message, options);
    this.name = 'GetpayinConnectionError';
    this.status = options?.status;
  }
}

/**
 * Thrown before a request leaves the SDK, when the parameters cannot produce a
 * valid call. Carries the name of the offending SDK field so a caller can point
 * at its own input rather than parse a message.
 *
 * The billing address raises this: a United States or Canadian address must
 * carry its state and postal code, because the gateway checks them against the
 * card. Sending the charge without them is worse than failing it: the issuer
 * sees no address to verify and may decline a payment it would have approved.
 *
 * It is also thrown for an empty or non-string `hashToken` option on the
 * webhook and return link calls, and for a customer, product or mandate id that
 * is blank, `.` or `..`.
 */
export class GetpayinValidationError extends GetpayinError {
  readonly field: string;

  constructor(message: string, field: string) {
    super(message);
    this.name = 'GetpayinValidationError';
    this.field = field;
  }
}
