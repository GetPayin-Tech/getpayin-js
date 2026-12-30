import type { ResolvedConfig } from '../config';
import { GetpayinValidationError } from '../errors';
import { execute } from '../http';
import {
  CARD_AUTHENTICATION_COMPLETE,
  CARD_AUTHENTICATION_SETUP,
  CARD_CHARGE,
  CARD_REVOKE,
  TOKENIZATION_CREATE,
} from '../internal/fieldOrders';
import type { EndpointSpec } from '../internal/fieldOrders';
import { buildSignedBody } from '../internal/sign-request';
import { serverTrim } from '../internal/trim';
import type {
  ChargeTokenAuthenticationRequired,
  ChargeTokenParams,
  ChargeTokenResult,
  ChargeWithoutAuthentication,
  CompleteAuthenticationParams,
  CreateTokenizationParams,
  CreateTokenizationResult,
  RequestOverrides,
  RevokeTokenParams,
  RevokeTokenResult,
  SetupAuthenticationParams,
  SetupAuthenticationResult,
} from '../types';

/**
 * The `data` fields `tokens/charge` (201) and `tokens/authentication/complete`
 * always send. A `data` object missing one is an unknown outcome.
 */
const TOKEN_CHARGE_FIELDS = [
  'invoice_id',
  'invoice_number',
  'amount',
  'currency',
  'paid_status',
  'card_token',
] as const;

interface RawTokenization {
  tokenization_id: string;
  tokenization_url: string;
  verification_amount: number;
  verification_currency: string;
  external_reference: string | null;
  status: string;
  card_token: string | null;
  expires_at: string;
}

interface RawTokenCharge {
  invoice_id: number;
  invoice_number: string;
  amount: number;
  currency: string;
  paid_status: string;
  card_token: string;
}

interface RawAuthenticationRequired {
  success?: boolean;
  status?: string;
  message?: string | null;
  data?: {
    invoice_id: number;
    card_token: string;
    step_up_url: string;
    access_token: string;
    authentication_transaction_id: string;
  };
}

interface RawChargeAnswer {
  success?: boolean;
  status?: string;
  message?: string | null;
  data?: RawTokenCharge;
}

interface RawAuthenticationSetup {
  card_token: string;
  reference_id: string;
  access_token: string;
  device_data_collection_url: string;
}

interface RawRevoke {
  message?: string;
}

export class Cards {
  constructor(private readonly config: ResolvedConfig) {}

  /**
   * Open a hosted card tokenization and return the address to send the payer to
   * (`POST /api/v2/integration/tokens/init`).
   *
   * No card data is sent to this call: the payer enters the card on GetPayIn's
   * checkout, which keeps your server out of card-data scope. The card is authorized
   * for one unit of currency to prove it is live and released at once. You receive the
   * reusable card token on the signed `card_token.created` webhook (or
   * `card_token.failed` when it could not be stored), and charge it later with
   * {@link Cards.charge}.
   *
   * Pass `externalReference` to make a retry safe: the same reference returns the run
   * already opened, or the card it produced. The call carries no `Idempotency-Key`, so
   * the SDK does not retry it on its own. Refused with 403 when card saving is not
   * enabled for the account.
   */
  async createTokenization(
    params: CreateTokenizationParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<CreateTokenizationResult> {
    const data = await this.send<RawTokenization, CreateTokenizationParams>(
      TOKENIZATION_CREATE,
      params,
      overrides,
    );

    return {
      tokenizationId: data.tokenization_id,
      tokenizationUrl: data.tokenization_url,
      verificationAmount: data.verification_amount,
      verificationCurrency: data.verification_currency,
      externalReference: data.external_reference ?? null,
      status: data.status,
      cardToken: data.card_token ?? null,
      expiresAt: String(data.expires_at),
    };
  }

  /**
   * Charge a previously vaulted card (`POST /api/v2/integration/tokens/charge`).
   *
   * Pass `items` to charge saved products instead of `price`, `product` and
   * `currency`. Pass `cvv`, `customerIp`, `userAgent` and `deviceFingerprintId`
   * when the payer is present, for the gateway's checks.
   *
   * To ask for 3-D Secure, run the flow below. A charge that sends no
   * authentication fields never resolves to an authentication step.
   *
   * 1. Call {@link Cards.setupAuthentication}, and load its
   *    `deviceDataCollectionUrl` in the payer's browser with its `accessToken`.
   * 2. Call `charge` with `authenticationReferenceId` set to the `referenceId` and
   *    `authenticationReturnUrl` set to where the issuer returns the payer.
   * 3. If the answer has `requiresAuthentication: true`, show the payer the
   *    issuer's page: post `accessToken` to `stepUpUrl`. Nothing was charged and
   *    nothing was declined.
   * 4. When the payer returns, call {@link Cards.completeAuthentication} with the
   *    `invoiceId` and `authenticationTransactionId` of that answer.
   *
   * A declined charge, including a failed authentication, throws
   * {@link GetpayinApiError} with status 422 and the gateway's reason in `message`
   * (`raw.reason_code` has its code). It has no invoice id; do not retry it as if
   * it were a transient failure.
   *
   * A 2xx answer whose body is not a JSON object holding a `data` object, has
   * a `success` other than `true`, or has a `data` object missing `invoice_id`, `invoice_number`,
   * `amount`, `currency`, `paid_status` or `card_token`, a 202 that is not the
   * authentication step (`success: false`, `status: 'requires_authentication'` and its
   * five details), and any other answer carrying `status: 'requires_authentication'`,
   * throws
   * {@link GetpayinChargeUnconfirmedError} with the real status: the card may
   * already be charged, so check your records or wait for the webhook before you
   * charge again. The SDK never retries it.
   */
  async charge(
    params: ChargeTokenParams & ChargeWithoutAuthentication,
    overrides?: RequestOverrides,
  ): Promise<ChargeTokenResult>;
  async charge(
    params: ChargeTokenParams,
    overrides?: RequestOverrides,
  ): Promise<ChargeTokenResult | ChargeTokenAuthenticationRequired>;
  async charge(
    params: ChargeTokenParams,
    overrides?: RequestOverrides,
  ): Promise<ChargeTokenResult | ChargeTokenAuthenticationRequired> {
    assertChargeParams(params);

    const body = buildSignedBody(
      CARD_CHARGE,
      params,
      this.config.publicToken,
      this.config.hashToken,
    );

    const answer = await execute<RawChargeAnswer>(this.config, {
      method: 'POST',
      path: CARD_CHARGE.path,
      body,
      idempotencyKey: overrides?.idempotencyKey,
      signal: overrides?.signal,
      envelope: true,
      acceptStatuses: [202],
      acceptBody: isAuthenticationStep,
      unreadableAnswer: 'charge',
      requiredFields: TOKEN_CHARGE_FIELDS,
    });

    if (isAuthenticationStep(answer as Record<string, unknown>)) {
      return toAuthenticationRequired(answer as RawAuthenticationRequired);
    }

    return toChargeResult(answer.data as RawTokenCharge);
  }

  /**
   * Begin 3-D Secure on a saved card
   * (`POST /api/v2/integration/tokens/authentication/setup`). Nothing is charged.
   * Load the returned `deviceDataCollectionUrl` in the payer's browser with the
   * `accessToken`, then pass `referenceId` as `authenticationReferenceId` to
   * {@link Cards.charge}.
   */
  async setupAuthentication(
    params: SetupAuthenticationParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<SetupAuthenticationResult> {
    const data = await this.send<RawAuthenticationSetup, SetupAuthenticationParams>(
      CARD_AUTHENTICATION_SETUP,
      params,
      overrides,
    );

    return {
      cardToken: data.card_token,
      referenceId: data.reference_id,
      accessToken: data.access_token,
      deviceDataCollectionUrl: data.device_data_collection_url,
    };
  }

  /**
   * Finish a charge the issuer paused for the payer
   * (`POST /api/v2/integration/tokens/authentication/complete`). Pass the
   * `invoiceId` and `authenticationTransactionId` from the
   * {@link ChargeTokenAuthenticationRequired} answer once the payer is back. A
   * failed authentication throws {@link GetpayinApiError} with status 422. The
   * call carries no idempotency key and the SDK does not retry it. A 2xx answer
   * whose body is not a JSON object holding a `data` object, has `success: false`,
   * or any `success` other than `true`, or has a `data` object missing one of the
   * fields listed on {@link Cards.charge},
   * and any 202, throws {@link GetpayinChargeUnconfirmedError} with the real status:
   * the card may already be charged, so check your records or wait for the
   * webhook.
   */
  async completeAuthentication(
    params: CompleteAuthenticationParams,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<ChargeTokenResult> {
    const data = await this.send<RawTokenCharge, CompleteAuthenticationParams>(
      CARD_AUTHENTICATION_COMPLETE,
      params,
      overrides,
      {
        unreadableAnswer: 'charge',
        requiredFields: TOKEN_CHARGE_FIELDS,
        requireSuccess: true,
        unexpectedStatuses: [202],
      },
    );

    return toChargeResult(data);
  }

  /** Revoke a vaulted card token (`POST /api/v2/integration/tokens/revoke`). Idempotent. */
  async revoke(
    params: RevokeTokenParams,
    overrides?: RequestOverrides,
  ): Promise<RevokeTokenResult> {
    const data = await this.send<RawRevoke, RevokeTokenParams>(CARD_REVOKE, params, overrides);

    return { message: data.message ?? 'Token revoked.' };
  }

  private async send<T, P extends object>(
    spec: EndpointSpec<P>,
    params: P,
    overrides?: RequestOverrides,
    transport?: {
      unreadableAnswer?: 'charge';
      requiredFields?: readonly string[];
      requireSuccess?: boolean;
      unexpectedStatuses?: readonly number[];
    },
  ): Promise<T> {
    const body = buildSignedBody(spec, params, this.config.publicToken, this.config.hashToken);

    return execute<T>(this.config, {
      unreadableAnswer: transport?.unreadableAnswer,
      requiredFields: transport?.requiredFields,
      requireSuccess: transport?.requireSuccess,
      unexpectedStatuses: transport?.unexpectedStatuses,
      method: 'POST',
      path: spec.path,
      body,
      idempotencyKey: spec.idempotent === true ? overrides?.idempotencyKey : undefined,
      signal: overrides?.signal,
    });
  }
}

function toChargeResult(data: RawTokenCharge): ChargeTokenResult {
  return {
    requiresAuthentication: false,
    invoiceId: data.invoice_id,
    invoiceNumber: data.invoice_number,
    amount: data.amount,
    currency: data.currency,
    paidStatus: data.paid_status,
    cardToken: data.card_token,
  };
}

const AUTHENTICATION_STEP_FIELDS = [
  'invoice_id',
  'card_token',
  'step_up_url',
  'access_token',
  'authentication_transaction_id',
] as const;

/**
 * Whether a 202 body is the authentication step: `success` is `false`, `status` is
 * `requires_authentication`, and `data` is a JSON object whose `invoice_id`,
 * `card_token`, `step_up_url`, `access_token` and `authentication_transaction_id` are
 * each a string or a number (null, booleans, objects and lists are refused), as the
 * server always sends them. Any other 202 is not an answer, so the HTTP layer throws
 * it as an unconfirmed charge with status 202.
 */
function isAuthenticationStep(body: Record<string, unknown>): boolean {
  const data = body.data;

  if (
    body.success !== false ||
    body.status !== 'requires_authentication' ||
    data === null ||
    typeof data !== 'object' ||
    Array.isArray(data)
  ) {
    return false;
  }

  return AUTHENTICATION_STEP_FIELDS.every((field) => {
    const value = (data as Record<string, unknown>)[field];

    return typeof value === 'string' || typeof value === 'number';
  });
}

function toAuthenticationRequired(
  answer: RawAuthenticationRequired,
): ChargeTokenAuthenticationRequired {
  const data = answer.data as NonNullable<RawAuthenticationRequired['data']>;

  return {
    requiresAuthentication: true,
    invoiceId: data.invoice_id,
    cardToken: data.card_token,
    stepUpUrl: data.step_up_url,
    accessToken: data.access_token,
    authenticationTransactionId: data.authentication_transaction_id,
    message: answer.message ?? null,
  };
}

function isBlank(value: unknown): boolean {
  return (
    value === undefined || value === null || (typeof value === 'string' && serverTrim(value) === '')
  );
}

function refuse(message: string, field: string): never {
  throw new GetpayinValidationError(message, field);
}

/**
 * Refuse a charge the server would answer with a 422, naming the SDK field that is
 * wrong: the price, product and currency a charge needs without `items` and
 * refuses with them, the two 3-D Secure fields that go together, and a security
 * code that is not 3 or 4 digits (the message never repeats the code).
 */
function assertChargeParams(params: ChargeTokenParams): void {
  if (params.items !== undefined && params.items !== null) {
    for (const field of ['price', 'product'] as const) {
      if (params[field] !== undefined && params[field] !== null) {
        refuse(`Do not send \`${field}\` together with \`items\`.`, field);
      }
    }
  } else {
    for (const field of ['currency', 'price', 'product'] as const) {
      if (isBlank(params[field])) {
        refuse(`\`${field}\` is required unless you pass \`items\`.`, field);
      }
    }
  }

  if (isBlank(params.authenticationReturnUrl) !== isBlank(params.authenticationReferenceId)) {
    refuse(
      '`authenticationReturnUrl` and `authenticationReferenceId` go together. Call `cards.setupAuthentication` first for the reference id.',
      isBlank(params.authenticationReferenceId)
        ? 'authenticationReferenceId'
        : 'authenticationReturnUrl',
    );
  }

  const challenge = params.authenticationChallenge;

  if (challenge !== undefined && challenge !== 'preference' && challenge !== 'mandate') {
    refuse(
      "`authenticationChallenge` must be 'preference' or 'mandate'.",
      'authenticationChallenge',
    );
  }

  if (!isBlank(params.cvv) && !/^\d{3,4}$/.test(serverTrim(String(params.cvv)))) {
    refuse('`cvv` must be 3 or 4 digits.', 'cvv');
  }
}
