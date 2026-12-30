import type { FetchResponse, ResolvedConfig } from './config';
import {
  GetpayinApiError,
  GetpayinChargeAlreadySubmittedError,
  GetpayinChargeUnconfirmedError,
  GetpayinConflictError,
  GetpayinConnectionError,
  GetpayinIdempotencyKeyError,
  GetpayinNotFoundError,
  GetpayinOutcomeUnknownError,
  GetpayinValidationError,
} from './errors';
import { VERSION } from './version';

/** What a 2xx answer without a `data` object means for a call. */
export type UnreadableKind = 'charge' | 'outcome' | 'read';

/**
 * Options for a single API request.
 *
 * - `path`: begins with a slash, e.g. `/api/v2/integration/init`.
 * - `body`: JSON body for POST and PATCH: wire fields, already trimmed and
 *   coerced; a list stays a list.
 * - `query`: query parameters. GET and DELETE carry the token and signatures
 *   here, because those methods have no body.
 * - `idempotencyKey`: sent as the `Idempotency-Key` header when provided.
 * - `signal`: optional caller abort signal, combined with the timeout.
 * - `replaySafe`: overrides the default replay-safety rule; set `true` for
 *   POSTs that are pure reads (check-status) so they can be retried.
 * - `envelope`: resolve with the whole success envelope instead of its `data`,
 *   for answers that carry more beside it (a list's `meta`).
 * - `acceptStatuses`: HTTP statuses, other than a plain success, whose body can be
 *   an answer and not an error, when `acceptBody` agrees: it resolves with the
 *   whole body, unparsed into `data`. A charge that waits for the payer to
 *   authenticate answers 202 with `success: false`.
 * - `acceptBody`: tells an answer from an error among the `acceptStatuses` bodies.
 *   Unset, any JSON object is an answer.
 * - `unreadableAnswer`: what a 2xx answer that is not a JSON object holding a
 *   `data` object means. `'charge'` throws {@link GetpayinChargeUnconfirmedError},
 *   for a call that may have charged a card; `'outcome'` throws
 *   {@link GetpayinOutcomeUnknownError}, for a call that may have changed an
 *   invoice; `'read'` throws a plain {@link GetpayinApiError}, for a call that
 *   changes nothing. Each carries the real status. Unset, a GET is `'read'` and
 *   any other call returns the body as it came.
 * - `requiredFields`: the fields the server always sends in `data` for this call.
 *   On a `'charge'` or `'outcome'` call, a `data` object missing one (absent or
 *   null) is that call's unknown-outcome error with the real status.
 * - `requireSuccess`: the server always sends `success: true` with this call's answer.
 *   On a `'charge'` or `'outcome'` call, a 2xx JSON object whose `success` is not
 *   `true` (absent, `"1"`, `1`) is that call's unknown-outcome error with the real
 *   status.
 * - `unexpectedStatuses`: 2xx statuses the server never answers this call with. On a
 *   `'charge'` or `'outcome'` call, one of them is that call's unknown-outcome error
 *   with the real status, whatever the body holds.
 */
export interface RequestOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
  idempotencyKey?: string;
  signal?: AbortSignal;
  replaySafe?: boolean;
  envelope?: boolean;
  acceptStatuses?: readonly number[];
  acceptBody?: (body: Record<string, unknown>) => boolean;
  unreadableAnswer?: UnreadableKind;
  requiredFields?: readonly string[];
  requireSuccess?: boolean;
  unexpectedStatuses?: readonly number[];
}

const RETRY_MAX_DELAY_MS = 8_000;

/**
 * The sentence the server gives, in English whatever the request language, when
 * a charge repeats an idempotency key whose first attempt was recorded without a
 * paid result. GetPayIn always sends this sentence in English, whatever the
 * request language.
 */
const CHARGE_ALREADY_SUBMITTED_MESSAGE =
  'This charge was already submitted with the same idempotency key.';

/** The longest `Idempotency-Key` the API accepts, counted in characters. */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 64;

const RUNTIME_SUFFIX =
  typeof process !== 'undefined' && process.versions?.node ? ` node/${process.versions.node}` : '';

/** Sent on every request so server-side logs can attribute traffic to a version. */
export const USER_AGENT = `getpayin-js/${VERSION}${RUNTIME_SUFFIX}`;

/**
 * Execute a request against the integration API and return the `data` payload
 * of the success envelope. Throws {@link GetpayinApiError} for non-success
 * responses and {@link GetpayinConnectionError} for network/timeout failures.
 *
 * Retries transient failures (429, 5xx, network errors, timeouts) with
 * exponential backoff and full jitter, honoring `Retry-After` when the server
 * sends it. A request is only ever replayed when doing so cannot double-charge:
 * GETs, requests carrying an `Idempotency-Key`, and calls explicitly flagged
 * `replaySafe`. A bare `vcc.charge` or `cards.charge` is NEVER retried. The
 * resources pass a key only to endpoints that honor it; settle, void and
 * reverse never carry one, so they are never replayed.
 *
 * An already-aborted signal never fires an `abort` event, so the listener in
 * the attempt would never run and the request would be sent anyway. For a
 * payments API that means charging after the caller has cancelled, so the
 * signal is checked before anything is sent.
 */
export async function execute<T>(config: ResolvedConfig, options: RequestOptions): Promise<T> {
  assertIdempotencyKey(options.idempotencyKey);

  if (options.signal?.aborted) {
    throw new GetpayinConnectionError(
      `Request to ${options.path} was aborted before it was sent.`,
      {
        cause: options.signal.reason,
      },
    );
  }

  const maxAttempts = isReplaySafe(options) ? config.maxRetries + 1 : 1;

  for (let attempt = 1; ; attempt++) {
    try {
      return await attemptRequest<T>(config, options);
    } catch (error) {
      if (attempt >= maxAttempts || !isTransient(error, options.signal)) {
        throw error;
      }

      await sleep(backoffMs(config, error, attempt), options.signal, options.path);
    }
  }
}

/**
 * Whether replaying this request is safe. Reads are always safe; writes are
 * only safe when the server can dedupe them via an idempotency key.
 */
function isReplaySafe(options: RequestOptions): boolean {
  return options.replaySafe ?? (options.method === 'GET' || hasIdempotencyKey(options));
}

/**
 * Whether the request carries a usable `Idempotency-Key`. The server treats a
 * blank one as no key, so a blank key neither makes a retry safe nor is sent.
 */
function hasIdempotencyKey(options: RequestOptions): boolean {
  return options.idempotencyKey !== undefined && options.idempotencyKey.trim() !== '';
}

/**
 * A key a header can carry unchanged: printable ASCII (0x21 to 0x7E), with
 * spaces allowed only between visible characters, because a client strips them
 * from the ends of a header value and the key sent would differ from the key
 * held.
 */
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;

/**
 * Refuse an `Idempotency-Key` that cannot be sent as written or that the server
 * would refuse, before anything is sent. A blank key is no key and passes. The
 * limit is 64 characters.
 */
function assertIdempotencyKey(key: string | undefined): void {
  if (key === undefined || key.trim() === '') {
    return;
  }

  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new GetpayinValidationError(
      'The idempotency key must be printable ASCII, with no space or control character at either end.',
      'idempotencyKey',
    );
  }

  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new GetpayinValidationError(
      `The idempotency key must not exceed ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`,
      'idempotencyKey',
    );
  }
}

/**
 * Whether the failure is worth another attempt. Exported for tests only: no
 * public call can produce an unknown-outcome error with a retryable status.
 */
export function isTransient(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return false;
  }

  if (error instanceof GetpayinOutcomeUnknownError) {
    return false;
  }

  if (error instanceof GetpayinConnectionError) {
    return true;
  }

  if (error instanceof GetpayinApiError) {
    return error.status === 429 || error.status >= 500;
  }

  return false;
}

/**
 * Exponential backoff with full jitter, bounded by {@link RETRY_MAX_DELAY_MS}.
 * A server-sent `Retry-After` wins over the computed delay.
 */
function backoffMs(config: ResolvedConfig, error: unknown, attempt: number): number {
  if (error instanceof GetpayinApiError && error.retryAfterMs !== undefined) {
    return Math.min(error.retryAfterMs, RETRY_MAX_DELAY_MS);
  }

  const ceiling = Math.min(config.retryBaseDelayMs * 2 ** (attempt - 1), RETRY_MAX_DELAY_MS);

  return Math.random() * ceiling;
}

function sleep(ms: number, signal: AbortSignal | undefined, path: string): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    function cleanup(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    function onAbort(): void {
      cleanup();
      reject(
        new GetpayinConnectionError(`Request to ${path} was aborted while waiting to retry.`, {
          cause: signal?.reason,
        }),
      );
    }

    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * One attempt: send, read the whole body, then map the response onto the
 * success envelope or an error. The timeout covers the body read too, and a body
 * that cannot be read to the end (cut off, or stalled past the timeout) is a
 * {@link GetpayinConnectionError} at any status, so a keyed call retries with the
 * same key.
 */
async function attemptRequest<T>(config: ResolvedConfig, options: RequestOptions): Promise<T> {
  const url = buildUrl(config.baseUrl, options.path, options.query);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': USER_AGENT,
  };
  let body: string | undefined;

  if (options.method === 'POST' || options.method === 'PATCH') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body ?? {});
  }

  if (hasIdempotencyKey(options) && options.idempotencyKey !== undefined) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }

  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  let response: FetchResponse;
  let rawText: string;
  let answeredStatus: number | undefined;

  try {
    const answer = await raceAbort(
      readAnswer(
        config,
        url,
        { method: options.method, headers, body },
        controller.signal,
        (status) => {
          answeredStatus = status;
        },
      ),
      controller.signal,
    );
    response = answer.response;
    rawText = answer.rawText;
  } catch (error) {
    if (controller.signal.aborted && !options.signal?.aborted) {
      throw new GetpayinConnectionError(
        `Request to ${options.path} timed out after ${config.timeoutMs}ms${answeredSuffix(answeredStatus)}.`,
        { cause: error, status: answeredStatus },
      );
    }

    throw new GetpayinConnectionError(failureMessage(options, answeredStatus), {
      cause: error,
      status: answeredStatus,
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }

  const parsed = safeJsonParse(rawText);

  if (
    options.acceptStatuses?.includes(response.status) === true &&
    isJsonObject(parsed) &&
    (options.acceptBody?.(parsed as Record<string, unknown>) ?? true)
  ) {
    return parsed as T;
  }

  const unreadable = options.unreadableAnswer ?? (options.method === 'GET' ? 'read' : undefined);

  const asksForAuthentication =
    isJsonObject(parsed) &&
    (parsed as Record<string, unknown>).status === 'requires_authentication';

  if (
    unreadable === 'charge' &&
    response.ok &&
    asksForAuthentication &&
    options.acceptStatuses !== undefined
  ) {
    throw toUnreadableAnswerError(
      unreadable,
      response.status,
      parsed,
      'asking for authentication without a valid authentication step',
    );
  }

  if (
    unreadable !== undefined &&
    response.ok &&
    options.acceptStatuses?.includes(response.status) === true
  ) {
    throw toUnreadableAnswerError(
      unreadable,
      response.status,
      parsed ?? rawText,
      asksForAuthentication
        ? 'asking for authentication without a valid authentication step'
        : 'without asking for authentication',
    );
  }

  if (
    response.ok &&
    unreadable !== undefined &&
    unreadable !== 'read' &&
    options.unexpectedStatuses?.includes(response.status) === true
  ) {
    throw toUnreadableAnswerError(
      unreadable,
      response.status,
      parsed ?? rawText,
      'with a status this call never answers with',
    );
  }

  if (
    response.ok &&
    isFailureEnvelope(parsed) &&
    unreadable !== undefined &&
    unreadable !== 'read'
  ) {
    throw toUnreadableAnswerError(unreadable, response.status, parsed, 'with success set to false');
  }

  if (!response.ok || isFailureEnvelope(parsed)) {
    throw toApiError(
      response.status,
      parsed,
      rawText,
      parseRetryAfter(response.headers.get('Retry-After')),
    );
  }

  if (
    options.requireSuccess === true &&
    unreadable !== undefined &&
    unreadable !== 'read' &&
    isJsonObject(parsed) &&
    (parsed as Record<string, unknown>).success !== true
  ) {
    throw toUnreadableAnswerError(
      unreadable,
      response.status,
      parsed,
      'without success set to true',
    );
  }

  if (unreadable !== undefined && !hasData(parsed, unreadable, options.envelope === true)) {
    throw toUnreadableAnswerError(unreadable, response.status, parsed ?? rawText);
  }

  const missing = unreadable === undefined ? [] : missingFields(parsed, options);

  if (unreadable !== undefined && missing.length > 0) {
    throw toUnreadableAnswerError(
      unreadable,
      response.status,
      parsed,
      `with a data object missing ${missing.join(', ')}`,
    );
  }

  if (options.envelope === true) {
    return parsed as T;
  }

  if (
    parsed !== null &&
    typeof parsed === 'object' &&
    'data' in (parsed as Record<string, unknown>)
  ) {
    return (parsed as { data: T }).data;
  }

  return parsed as T;
}

/**
 * The message for a request that failed without a timeout: a plain failure, a
 * caller abort after the server answered, or a body cut off after the headers.
 */
function failureMessage(options: RequestOptions, status: number | undefined): string {
  if (status === undefined) {
    return `Request to ${options.path} failed.`;
  }

  if (options.signal?.aborted) {
    return `Request to ${options.path} failed after the server answered ${status}.`;
  }

  const applied = options.method === 'GET' ? '' : ', so a write may have been applied';

  return `Request to ${options.path} answered ${status} but the body was cut off${applied}.`;
}

/** The clause that says the server had already answered when the body read timed out. */
function answeredSuffix(status: number | undefined): string {
  return status === undefined ? '' : ` after the server answered ${status}`;
}

/**
 * Send the request and read the whole body. The signal goes to `fetch`, but a
 * custom `fetch` or a body stream may ignore it, so the caller races this
 * against the signal.
 */
async function readAnswer(
  config: ResolvedConfig,
  url: string,
  init: { method: string; headers: Record<string, string>; body: string | undefined },
  signal: AbortSignal,
  onHeaders: (status: number) => void,
): Promise<{ response: FetchResponse; rawText: string }> {
  const response = await config.fetch(url, { ...init, signal });
  onHeaders(response.status);
  const rawText = await response.text();

  return { response, rawText };
}

/**
 * Settle with `work`, or reject with the signal's reason as soon as it aborts,
 * whichever comes first. This makes the timeout fire even when the `fetch` or the
 * body read ignores the signal. A late failure of `work` after an abort is
 * swallowed so it cannot surface as an unhandled rejection, and the abort
 * listener is always removed.
 */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => undefined);

  return new Promise<T>((resolve, reject) => {
    function onAbort(): void {
      reject(signal.reason);
    }

    if (signal.aborted) {
      onAbort();

      return;
    }

    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** `Retry-After` is either delta-seconds or an HTTP date. Returns milliseconds. */
function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || value.trim() === '') {
    return undefined;
  }

  const seconds = Number(value);

  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000);
  }

  const timestamp = Date.parse(value);

  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - Date.now());
  }

  return undefined;
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, string>): string {
  const url = `${baseUrl}${path}`;

  if (!query || Object.keys(query).length === 0) {
    return url;
  }

  const search = new URLSearchParams(query).toString();

  return `${url}?${search}`;
}

function safeJsonParse(text: string): unknown {
  if (text.trim() === '') {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function isJsonObject(parsed: unknown): boolean {
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
}

/**
 * Whether the body is a JSON object holding a `data` object. A list read
 * (`envelope`) holds a list under `data` and a `meta` object instead.
 */
function hasData(parsed: unknown, kind: UnreadableKind, envelope: boolean): boolean {
  if (!isJsonObject(parsed)) {
    return false;
  }

  const answer = parsed as Record<string, unknown>;

  if (kind === 'read' && envelope) {
    return Array.isArray(answer.data) && isJsonObject(answer.meta);
  }

  return isJsonObject(answer.data);
}

/**
 * The `requiredFields` that the answer's `data` object lacks. A field that is
 * absent or null counts as lacking; `0` and an empty string do not.
 */
function missingFields(parsed: unknown, options: RequestOptions): string[] {
  const required = options.requiredFields;

  if (required === undefined || !isJsonObject(parsed)) {
    return [];
  }

  const data = (parsed as Record<string, unknown>).data as Record<string, unknown>;

  return required.filter((field) => data[field] === undefined || data[field] === null);
}

/**
 * The error for a 2xx answer that cannot be taken as the call's result: a body
 * that is not a JSON object holding a `data` object (the default `reason`), or
 * one the caller names. A charge or an invoice action may have taken effect, so
 * the message says the outcome is unknown. Every one carries the real status, and
 * a 2xx is never retried.
 */
function toUnreadableAnswerError(
  kind: UnreadableKind,
  status: number,
  raw: unknown,
  reason = 'with a body that is not a JSON object holding a data object',
): GetpayinApiError {
  if (kind === 'charge') {
    return new GetpayinChargeUnconfirmedError(
      `The API answered ${status} ${reason}, so the outcome of the charge is unknown and it may have gone through. Check your records or wait for the webhook before you charge again.`,
      { status, raw },
    );
  }

  if (kind === 'outcome') {
    return new GetpayinOutcomeUnknownError(
      `The API answered ${status} ${reason}, so the outcome is unknown and the request may have been applied. Check the invoice with checkStatus or wait for the webhook before you send it again.`,
      { status, raw },
    );
  }

  return new GetpayinApiError(`The API answered ${status} ${reason}.`, { status, raw });
}

function isFailureEnvelope(parsed: unknown): boolean {
  return (
    parsed !== null &&
    typeof parsed === 'object' &&
    'success' in (parsed as Record<string, unknown>) &&
    (parsed as { success: unknown }).success === false
  );
}

function toApiError(
  status: number,
  parsed: unknown,
  rawText: string,
  retryAfterMs?: number,
): GetpayinApiError {
  const envelope =
    parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const nestedData =
    envelope.data !== null && typeof envelope.data === 'object'
      ? (envelope.data as Record<string, unknown>)
      : {};
  const message =
    firstString(envelope.message, nestedData.message) ??
    `GetPayin API request failed with status ${status}.`;
  const errors =
    envelope.errors !== null && typeof envelope.errors === 'object'
      ? (envelope.errors as Record<string, unknown>)
      : undefined;

  const params = { status, errors, raw: parsed ?? rawText, retryAfterMs };

  if (status === 404) {
    return new GetpayinNotFoundError(message, params);
  }

  if (status === 409) {
    return new GetpayinConflictError(message, params);
  }

  if (status === 422 && envelope.unconfirmed === true) {
    return new GetpayinChargeUnconfirmedError(message, params);
  }

  const keyReason = status === 422 ? firstErrorOf(errors, 'idempotency_key') : undefined;

  if (keyReason !== undefined) {
    return new GetpayinIdempotencyKeyError(keyReason, params);
  }

  if (
    status === 422 &&
    message === CHARGE_ALREADY_SUBMITTED_MESSAGE &&
    (errors === undefined || Object.keys(errors).length === 0)
  ) {
    return new GetpayinChargeAlreadySubmittedError(message, params);
  }

  return new GetpayinApiError(message, params);
}

/** The first message the server gave for one field, or undefined when it gave none. */
function firstErrorOf(
  errors: Record<string, unknown> | undefined,
  field: string,
): string | undefined {
  const value = errors?.[field];

  if (typeof value === 'string' && value.trim() !== '') {
    return value;
  }

  if (Array.isArray(value)) {
    return firstString(...value);
  }

  return undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value;
    }
  }

  return undefined;
}
