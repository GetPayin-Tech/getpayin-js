import type { ResolvedConfig } from './config';
import { hasValidCoreShape } from './internal/core-fields';
import { GetpayinSignatureError } from './errors';
import { resolveHashToken } from './internal/hash-token';
import { buildSignature, buildSignatureV2, signaturesEqual } from './signature';
import type { SignatureContext } from './signature';

/**
 * A return link in any of the forms you may be holding: the full address (a web
 * page's `https://…` or an app's `myapp://…` deep link), just its query string,
 * a parsed `URL` or `URLSearchParams`, or the query parameters as an object
 * such as Express's `req.query`. Values are typed `unknown` so a framework's
 * parsed object fits; anything but a string or number is refused at runtime.
 */
export type ReturnLinkInput = string | URL | URLSearchParams | Readonly<Record<string, unknown>>;

/**
 * Which link is being checked. Version 2 signatures name the link they were made
 * for, so a signature from a browser redirect never verifies as an app return
 * link, or the reverse.
 */
export type ReturnLinkContext = Extract<SignatureContext, 'redirect' | 'app_return'>;

/**
 * Options for {@link ReturnLinks.verify}.
 *
 * - `context`: `redirect` for the address the payer's browser returns to,
 *   `app_return` for a mobile app's return link.
 * - `hashToken`: overrides the client's hashToken. It must be a non-empty
 *   string, or `verify` and `isValid` throw `GetpayinValidationError`.
 * - `expectedState`: the `returnState` you sent when you created the payment.
 *   When the key is present, the link's `state` must equal it, and an undefined
 *   or empty value is refused. Leave the key out to skip the check.
 * - `requireSignatureV2`: a link that carries no `signature_v2` is refused unless
 *   this is `false`, which falls back to the version 1 signature. Version 2
 *   binds each value to its field, so the SDK trusts more fields under it: leave
 *   this on unless your integration does not send version 2.
 */
export interface VerifyReturnLinkOptions {
  context: ReturnLinkContext;
  hashToken?: string;
  expectedState?: string;
  requireSignatureV2?: boolean;
}

/**
 * A return link whose signature verified.
 *
 * `signatureVersion` 2 means `success`, `invoiceId`, `invoiceStatus`, `message`
 * and `externalReference` are all authenticated. At version 1 only `success`,
 * `invoiceId` and `invoiceStatus` are: `message` is left undefined and the text
 * the link claims is on `unverifiedMessage`, and `externalReference` is left
 * undefined (read it from `raw`, knowing it is not authenticated).
 *
 * `state` travels outside both signatures and is yours to compare, which
 * `expectedState` does for you. `unverifiedAuthCode` and `unverifiedCardToken`
 * are the `auth_code` and `card_token` the link carries, and are not verified.
 * Other fields on the link are not verified, so do not act on them.
 */
export interface VerifiedReturnLink {
  signatureVersion: 1 | 2;
  success: boolean;
  invoiceId: number;
  invoiceStatus: string;
  message?: string;
  unverifiedMessage?: string;
  externalReference?: string;
  state?: string;
  unverifiedAuthCode?: string;
  unverifiedCardToken?: string;
  raw: Record<string, string>;
}

/** Parameters the signatures cover. Anything else on the link is yours or unsigned. */
const SIGNED_PARAMETERS = [
  'success',
  'invoice_id',
  'invoice_status',
  'message',
  'external_reference',
] as const;

/** Parameters that must not be repeated: a repeat could be read either way. */
const SINGLE_VALUE_PARAMETERS = [
  ...SIGNED_PARAMETERS,
  'signature',
  'signature_v2',
  'state',
  'auth_code',
  'card_token',
] as const;

/**
 * Verifies the address a payer is sent back to after paying: the browser
 * redirect to your `redirectionUrl`, and the return link of a mobile app
 * integration.
 *
 * Both carry `success`, `invoice_id`, `invoice_status`, `message` and, when you
 * created the payment with an `externalReference`, `external_reference`, all
 * signed. They also carry `signature` (version 1) and `signature_v2`. `state`
 * (your `returnState`) is added after the signatures and is not covered by
 * them. Other fields on the link are not verified.
 *
 * A payer controls their own browser, so never mark an order paid from a return
 * link alone when a webhook can confirm it: verify the link to show the right
 * page, and let the webhook be the record.
 */
export class ReturnLinks {
  constructor(private readonly config: ResolvedConfig) {}

  /**
   * Verify a return link and return its fields. Throws
   * {@link GetpayinSignatureError} when a signature is missing or does not match,
   * or when `expectedState` is given and the link's `state` differs.
   *
   * When the link carries `signature_v2` it must verify, and a mismatch is never
   * retried against version 1. Only a link with no `signature_v2` is checked
   * against `signature` when you pass `requireSignatureV2: false`, and then only
   * against the exact shape the server sends;
   * that result leaves `message` undefined, see {@link VerifiedReturnLink}.
   */
  verify(link: ReturnLinkInput, options: VerifyReturnLinkOptions): VerifiedReturnLink {
    const params = this.parameters(link);
    const hashToken = resolveHashToken(options.hashToken, this.config.hashToken);
    const providedV2 = params.signature_v2;

    if (providedV2 !== undefined) {
      this.assertCoreFieldsPresent(params);

      if (!signaturesEqual(this.signatureV2(params, options.context, hashToken), providedV2)) {
        throw new GetpayinSignatureError('Return link signature verification failed.');
      }

      this.assertExpectedState(params, options);

      return this.toLink(params, 2);
    }

    if (options.requireSignatureV2 !== false) {
      throw new GetpayinSignatureError('Return link is missing signature_v2.');
    }

    const provided = params.signature;

    if (provided === undefined || provided === '') {
      throw new GetpayinSignatureError('Return link is missing a signature.');
    }

    if (
      !hasValidCoreShape({
        success: params.success,
        invoiceId: params.invoice_id,
        invoiceStatus: params.invoice_status,
        message: params.message,
      })
    ) {
      throw new GetpayinSignatureError('Return link does not have the expected shape.');
    }

    if (!signaturesEqual(this.signatureV1(params, hashToken), provided)) {
      throw new GetpayinSignatureError('Return link signature verification failed.');
    }

    this.assertExpectedState(params, options);

    return this.toLink(params, 1);
  }

  /** Non-throwing variant of {@link verify}. */
  isValid(link: ReturnLinkInput, options: VerifyReturnLinkOptions): boolean {
    try {
      this.verify(link, options);

      return true;
    } catch (error) {
      if (error instanceof GetpayinSignatureError) {
        return false;
      }

      throw error;
    }
  }

  /**
   * The signed fields exactly as GetPayIn signs them: the four core fields
   * (a `message` the link does not carry was signed as empty, because an empty
   * message is dropped from the query string) and `external_reference` only when
   * the link has one.
   */
  private signedFields(params: Record<string, string>): Record<string, string> {
    const fields: Record<string, string> = {};

    for (const name of SIGNED_PARAMETERS) {
      if (params[name] !== undefined) {
        fields[name] = params[name];
      }
    }

    fields.message ??= '';

    return fields;
  }

  /**
   * Refuse a version 2 link that lacks a field the verified result reports:
   * the server always signs `success`, `invoice_id` and `invoice_status`. Only
   * `message` may be missing, because an empty one is dropped from the query.
   */
  private assertCoreFieldsPresent(params: Record<string, string>): void {
    for (const name of ['success', 'invoice_id', 'invoice_status']) {
      if (params[name] === undefined) {
        throw new GetpayinSignatureError(`Return link is missing "${name}".`);
      }
    }
  }

  private signatureV2(
    params: Record<string, string>,
    context: ReturnLinkContext,
    hashToken: string,
  ): string {
    return buildSignatureV2(context, this.signedFields(params), hashToken);
  }

  private signatureV1(params: Record<string, string>, hashToken: string): string {
    const fields = this.signedFields(params);
    const order = [...SIGNED_PARAMETERS].filter((name) => fields[name] !== undefined);

    return buildSignature(
      order.map((name) => fields[name] ?? ''),
      hashToken,
    );
  }

  /**
   * Compare the link's `state` with the one you sent, in constant time. A link
   * with no `state` fails when one was expected. An `expectedState` key whose
   * value is undefined or empty is refused rather than skipped: it usually
   * means the state you stored was lost, and skipping the check would accept a
   * forged `state`. Leave the key out to skip the check.
   */
  private assertExpectedState(
    params: Record<string, string>,
    options: VerifyReturnLinkOptions,
  ): void {
    if (!('expectedState' in options)) {
      return;
    }

    const expected = options.expectedState;

    if (typeof expected !== 'string' || expected === '') {
      throw new GetpayinSignatureError('Return link expectedState is empty.');
    }

    const actual = params.state;

    if (actual === undefined || !signaturesEqual(actual, expected)) {
      throw new GetpayinSignatureError('Return link state does not match the expected state.');
    }
  }

  private toLink(params: Record<string, string>, signatureVersion: 1 | 2): VerifiedReturnLink {
    const link: VerifiedReturnLink = {
      signatureVersion,
      success: params.success === '1',
      invoiceId: Number(params.invoice_id),
      invoiceStatus: params.invoice_status ?? '',
      raw: { ...params },
    };

    if (signatureVersion === 2) {
      link.message = params.message ?? '';
    } else {
      link.unverifiedMessage = params.message ?? '';
    }

    if (signatureVersion === 2 && params.external_reference !== undefined) {
      link.externalReference = params.external_reference;
    }

    if (params.state !== undefined) {
      link.state = params.state;
    }

    if (params.auth_code !== undefined) {
      link.unverifiedAuthCode = params.auth_code;
    }

    if (params.card_token !== undefined) {
      link.unverifiedCardToken = params.card_token;
    }

    return link;
  }

  /**
   * The link's query parameters as one value each. A parameter the signatures or
   * the `state` depend on that appears twice is refused. The result has no prototype, so a
   * parameter named `__proto__` is kept as a parameter and not dropped.
   */
  private parameters(link: ReturnLinkInput): Record<string, string> {
    const pairs = this.pairs(link);
    const params: Record<string, string> = Object.create(null) as Record<string, string>;
    const seen = new Set<string>();

    for (const [name, value] of pairs) {
      if ((SINGLE_VALUE_PARAMETERS as readonly string[]).includes(name) && seen.has(name)) {
        throw new GetpayinSignatureError(`Return link repeats the "${name}" parameter.`);
      }

      seen.add(name);
      params[name] = value;
    }

    return params;
  }

  /**
   * The name and value pairs of a link. For an object, a parameter the verifier
   * reads must be a string or a number: a framework that parses a repeated or
   * bracketed name into an array (the `qs` shape) would otherwise have it
   * flattened by `String()` into a value no one sent, so it is refused.
   */
  private pairs(link: ReturnLinkInput): Array<[string, string]> {
    if (link instanceof URL) {
      return [...link.searchParams.entries()];
    }

    if (link instanceof URLSearchParams) {
      return [...link.entries()];
    }

    if (typeof link === 'string') {
      return [...new URLSearchParams(this.queryOf(link)).entries()];
    }

    const pairs: Array<[string, string]> = [];

    for (const [name, value] of Object.entries(link)) {
      if (value === undefined || value === null) {
        continue;
      }

      if (
        (SINGLE_VALUE_PARAMETERS as readonly string[]).includes(name) &&
        typeof value !== 'string' &&
        typeof value !== 'number'
      ) {
        throw new GetpayinSignatureError(`Return link parameter "${name}" is not a single value.`);
      }

      pairs.push([name, String(value)]);
    }

    return pairs;
  }

  /**
   * The query string of a string input. A URL (`scheme://…`) or a path (`/…`) has
   * its query after the first `?`; anything else is the query itself, and one
   * leading `?` with nothing before it (the `location.search` form) is dropped. A raw `#` is
   * refused in every form, because a browser never sends a fragment to a server and
   * the server percent-encodes `#` inside a value, so a link that has one was not
   * taken from a request. A raw `?` inside the query is refused for the same
   * reason, because the server encodes it: in a bare query any `?` after that leading
   * one is refused, and in a URL or a path any `?` after the first one is refused.
   */
  private queryOf(link: string): string {
    if (link.includes('#')) {
      throw new GetpayinSignatureError('Return link contains a "#" fragment.');
    }

    const isAddress = /^[a-z][a-z0-9+.-]*:\/\//i.test(link) || link.startsWith('/');
    const query = isAddress
      ? link.slice(link.indexOf('?') + 1)
      : link.startsWith('?')
        ? link.slice(1)
        : link;

    if (isAddress && !link.includes('?')) {
      return '';
    }

    if (query.includes('?')) {
      throw new GetpayinSignatureError('Return link query contains a raw "?".');
    }

    return query;
  }
}
