import type { ResolvedConfig } from '../config';
import { GetpayinValidationError } from '../errors';
import { execute } from '../http';
import { INVOICE_CREATE } from '../internal/fieldOrders';
import { buildSignedBody } from '../internal/sign-request';
import { serverTrim } from '../internal/trim';
import type { CreateInvoiceParams, CreateInvoiceResult, RequestOverrides } from '../types';

interface RawCheckout {
  checkout_url: string;
  invoice_id: number;
  expires_at: string;
  external_reference?: string;
  tokenization_id?: string;
  fields?: {
    client_token: string;
    sdk_url: string;
    origin: string;
    expires_at: string;
  };
}

export class Invoices {
  constructor(private readonly config: ResolvedConfig) {}

  /**
   * Create an invoice and return a temporary signed checkout URL
   * (`POST /api/v2/integration/init`). Redirect the payer to `checkoutUrl`.
   *
   * Pass `customerId` to charge a saved customer, or `items` to charge saved
   * products; see {@link CreateInvoiceParams}. A call the server would refuse for
   * a missing or conflicting field throws {@link GetpayinValidationError} first.
   *
   * Pass `tokenize: true` to keep the payer's card as well as charging it; the
   * result then carries a `tokenizationId` and the card arrives on the
   * `card_token.created` webhook. Refused with 403 when the account is not
   * allowed to store cards. With `mode: 'fields'` it also needs
   * `tokenizationConsentText`.
   *
   * Pass `mode: 'fields'` to collect the card on your own page; the result then
   * also carries a `fields` block whose `clientToken` drives
   * `@getpayin/getpayin/fields`. `checkoutUrl` comes back either way and stays
   * the fallback — wallets are only available there.
   */
  async create(
    params: CreateInvoiceParams,
    overrides?: RequestOverrides,
  ): Promise<CreateInvoiceResult> {
    assertInvoiceParams(params);

    const body = buildSignedBody(
      INVOICE_CREATE,
      params,
      this.config.publicToken,
      this.config.hashToken,
    );

    const data = await execute<RawCheckout>(this.config, {
      method: 'POST',
      path: INVOICE_CREATE.path,
      body,
      idempotencyKey: overrides?.idempotencyKey,
      signal: overrides?.signal,
    });

    const result: CreateInvoiceResult = {
      checkoutUrl: data.checkout_url,
      invoiceId: data.invoice_id,
      expiresAt: String(data.expires_at),
    };

    if (data.external_reference !== undefined && data.external_reference !== null) {
      result.externalReference = String(data.external_reference);
    }

    if (data.tokenization_id !== undefined && data.tokenization_id !== null) {
      result.tokenizationId = String(data.tokenization_id);
    }

    if (data.fields) {
      result.fields = {
        clientToken: data.fields.client_token,
        sdkUrl: data.fields.sdk_url,
        origin: data.fields.origin,
        expiresAt: String(data.fields.expires_at),
      };
    }

    return result;
  }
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
 * Refuse a call the server would answer with a 422, naming the SDK field that is
 * wrong, before anything is signed or sent: the payer fields the call needs when
 * it names no customer, the order fields it needs without items and refuses with
 * them, installments, and the consent text hosted fields need to keep a card.
 */
function assertInvoiceParams(params: CreateInvoiceParams): void {
  if (isBlank(params.customerId)) {
    for (const field of ['firstName', 'lastName', 'email'] as const) {
      if (isBlank(params[field])) {
        refuse(`\`${field}\` is required unless you pass a \`customerId\`.`, field);
      }
    }
  }

  if (params.items !== undefined && params.items !== null) {
    for (const field of ['orderTitle', 'orderAmount'] as const) {
      if (params[field] !== undefined && params[field] !== null) {
        refuse(`Do not send \`${field}\` together with \`items\`.`, field);
      }
    }
  } else {
    for (const field of ['orderTitle', 'orderAmount', 'currency'] as const) {
      if (isBlank(params[field])) {
        refuse(`\`${field}\` is required unless you pass \`items\`.`, field);
      }
    }
  }

  assertInstallments(params);

  if (
    params.tokenize === true &&
    params.mode === 'fields' &&
    isBlank(params.tokenizationConsentText)
  ) {
    refuse(
      'Saving a card with `mode: "fields"` requires `tokenizationConsentText`: the exact wording the payer agreed to.',
      'tokenizationConsentText',
    );
  }
}

function assertInstallments(params: CreateInvoiceParams): void {
  const { installments, installmentsEnabled } = params;

  if (installmentsEnabled === true && (installments === undefined || installments === null)) {
    refuse('`installments` is required when `installmentsEnabled` is true.', 'installments');
  }

  if (
    installments !== undefined &&
    installments !== null &&
    (!Number.isInteger(installments) || installments < 2 || installments > 24)
  ) {
    refuse('`installments` must be a whole number from 2 to 24.', 'installments');
  }
}
