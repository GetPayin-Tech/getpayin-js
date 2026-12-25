import type { ResolvedConfig } from '../config';
import { execute } from '../http';
import { CARD_CHARGE, CARD_REVOKE, TOKENIZATION_CREATE } from '../internal/fieldOrders';
import type { EndpointSpec } from '../internal/fieldOrders';
import { buildSignedBody } from '../internal/sign-request';
import type {
  ChargeTokenParams,
  ChargeTokenResult,
  CreateTokenizationParams,
  CreateTokenizationResult,
  RequestOverrides,
  RevokeTokenParams,
  RevokeTokenResult,
} from '../types';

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

  /** Charge a previously vaulted card (`POST /api/v2/integration/tokens/charge`). */
  async charge(
    params: ChargeTokenParams,
    overrides?: RequestOverrides,
  ): Promise<ChargeTokenResult> {
    const data = await this.send<RawTokenCharge, ChargeTokenParams>(CARD_CHARGE, params, overrides);

    return {
      invoiceId: data.invoice_id,
      invoiceNumber: data.invoice_number,
      amount: data.amount,
      currency: data.currency,
      paidStatus: data.paid_status,
      cardToken: data.card_token,
    };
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
  ): Promise<T> {
    const body = buildSignedBody(spec, params, this.config.publicToken, this.config.hashToken);

    return execute<T>(this.config, {
      method: 'POST',
      path: spec.path,
      body,
      idempotencyKey: overrides?.idempotencyKey,
      signal: overrides?.signal,
    });
  }
}
