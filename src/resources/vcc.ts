import type { ResolvedConfig } from '../config';
import { GetpayinValidationError } from '../errors';
import { execute } from '../http';
import { VCC_CHARGE } from '../internal/fieldOrders';
import { buildSignedBody } from '../internal/sign-request';
import { serverTrim } from '../internal/trim';
import type { RequestOverrides, VccChargeParams, VccChargeResult } from '../types';

interface RawVccCharge {
  invoice_id: number;
  invoice_number: string;
  amount: number;
  currency: string;
  paid_status: string;
}

export class Vcc {
  constructor(private readonly config: ResolvedConfig) {}

  /**
   * Server-to-server card charge with raw card data
   * (`POST /api/v2/integration/vcc/charge`). Requires PCI scope to send PAN/CVV.
   *
   * A United States or Canadian billing address must carry its state and postal code; the SDK
   * throws {@link GetpayinValidationError} rather than send a charge the issuer cannot verify.
   *
   * Pass `items` to charge saved products instead of `price` and `product`; the
   * products' currency is used, so `currencyId` becomes optional.
   *
   * A declined card throws {@link GetpayinApiError} (status 422) carrying the gateway's
   * reason. Treat a decline as an answer, not a failed attempt: many are final, such as a card
   * the issuer does not allow for this kind of payment or one its own rules refuse. Retrying
   * under a fresh `idempotencyKey` simply asks the issuer the same question again and opens
   * another invoice. Resend only what you genuinely believe could succeed, and re-use the same
   * `idempotencyKey` to replay an earlier outcome rather than charge twice.
   *
   * Not every 422 is a decline. When the bank never answered, or an earlier attempt for the same
   * card and amount is still unanswered, the call throws {@link GetpayinChargeUnconfirmedError}:
   * the card may already be charged, so check your records or wait for the webhook before you
   * charge again. A repeated charge can also throw {@link GetpayinChargeAlreadySubmittedError}.
   * A 2xx answer throws {@link GetpayinChargeUnconfirmedError} with the real status, for the
   * same reason, when its body is not a JSON object holding a `data` object, has
   * a `success` other than `true`, or has a `data` object missing `invoice_id`, `invoice_number`, `amount`,
   * `currency` or `paid_status`, and for any 202, which the server never sends here.
   */
  async charge(params: VccChargeParams, overrides?: RequestOverrides): Promise<VccChargeResult> {
    assertVccChargeParams(params);

    const body = buildSignedBody(
      VCC_CHARGE,
      params,
      this.config.publicToken,
      this.config.hashToken,
    );

    const data = await execute<RawVccCharge>(this.config, {
      method: 'POST',
      path: VCC_CHARGE.path,
      body,
      idempotencyKey: overrides?.idempotencyKey,
      signal: overrides?.signal,
      unreadableAnswer: 'charge',
      unexpectedStatuses: [202],
      requireSuccess: true,
      requiredFields: ['invoice_id', 'invoice_number', 'amount', 'currency', 'paid_status'],
    });

    return {
      invoiceId: data.invoice_id,
      invoiceNumber: data.invoice_number,
      amount: data.amount,
      currency: data.currency,
      paidStatus: data.paid_status,
    };
  }
}

function isBlank(value: unknown): boolean {
  return (
    value === undefined || value === null || (typeof value === 'string' && serverTrim(value) === '')
  );
}

/**
 * Refuse a charge the server would answer with a 422, naming the SDK field that is
 * wrong: `price` and `product` are refused next to `items`, and `currencyId`,
 * `price` and `product` are required without it.
 */
function assertVccChargeParams(params: VccChargeParams): void {
  if (params.items !== undefined && params.items !== null) {
    for (const field of ['price', 'product'] as const) {
      if (params[field] !== undefined && params[field] !== null) {
        throw new GetpayinValidationError(
          `Do not send \`${field}\` together with \`items\`.`,
          field,
        );
      }
    }

    return;
  }

  for (const field of ['currencyId', 'price', 'product'] as const) {
    if (isBlank(params[field])) {
      throw new GetpayinValidationError(
        `\`${field}\` is required unless you pass \`items\`.`,
        field,
      );
    }
  }
}
