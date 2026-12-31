import type { ResolvedConfig } from '../config';
import type { UnreadableKind } from '../http';
import { execute } from '../http';
import {
  PAYMENT_CHECK_STATUS,
  PAYMENT_REFUND,
  PAYMENT_REVERSE_AUTHORIZATION,
  PAYMENT_SETTLE,
  PAYMENT_VOID,
} from '../internal/fieldOrders';
import type { EndpointSpec } from '../internal/fieldOrders';
import { buildSignedBody } from '../internal/sign-request';
import type {
  AmountParams,
  InvoiceRef,
  PaymentResult,
  RefundResult,
  RequestOverrides,
} from '../types';

/** The `data` fields settle, void, reverse and refund always send, with `auth_code` and `refund_amount` optional. */
const PAYMENT_FIELDS = ['invoice_id', 'paid_status'] as const;

type SignalOverride = Pick<RequestOverrides, 'signal'>;

interface RawPayment {
  invoice_id: number;
  paid_status: string;
  auth_code: string | null;
}

interface RawRefund extends RawPayment {
  refund_amount: number | null;
}

export class Payments {
  constructor(private readonly config: ResolvedConfig) {}

  /**
   * Void a paid invoice (`POST /api/integration/void`). Never retried: the API
   * does not read an `Idempotency-Key` here, so sending it again could act twice. A 2xx
   * answer that is not a JSON object holding a `data` object, has `success: false`, or has a
   * `data` object missing `invoice_id` or `paid_status` throws
   * {@link GetpayinOutcomeUnknownError} with the real status: check the invoice with
   * {@link Payments.checkStatus} before you send it again.
   */
  async void(params: InvoiceRef, overrides?: SignalOverride): Promise<PaymentResult> {
    return this.mapPayment(
      await this.send<RawPayment, InvoiceRef>(PAYMENT_VOID, params, overrides, {
        unreadableAnswer: 'outcome',
        requiredFields: PAYMENT_FIELDS,
      }),
    );
  }

  /**
   * Refund a paid invoice, full or partial (`POST /api/integration/refund`).
   * Pass `idempotencyKey` to make retries safe: the API honors it here, and the
   * same key with different terms is refused with 409. A 2xx answer that is not a
   * JSON object holding a `data` object, has `success: false`, or has a `data` object missing
   * `invoice_id` or `paid_status` throws {@link GetpayinOutcomeUnknownError} with the real
   * status, and the SDK never retries it: check the invoice with {@link Payments.checkStatus}.
   */
  async refund(params: AmountParams, overrides?: RequestOverrides): Promise<RefundResult> {
    const data = await this.send<RawRefund, AmountParams>(PAYMENT_REFUND, params, overrides, {
      unreadableAnswer: 'outcome',
      requiredFields: PAYMENT_FIELDS,
    });

    return { ...this.mapPayment(data), refundAmount: data.refund_amount ?? null };
  }

  /**
   * Capture an authorized invoice (`POST /api/integration/settle`). Never
   * retried: the API does not read an `Idempotency-Key` here, so sending it again
   * after a lost answer could capture twice. If the answer is lost, call
   * {@link Payments.checkStatus} before you capture again. A 2xx answer that is not
   * a JSON object holding a `data` object, has `success: false`, or has a `data` object missing
   * `invoice_id` or `paid_status` throws {@link GetpayinOutcomeUnknownError} with the real
   * status: check the invoice the same way.
   */
  async settle(params: AmountParams, overrides?: SignalOverride): Promise<PaymentResult> {
    return this.mapPayment(
      await this.send<RawPayment, AmountParams>(PAYMENT_SETTLE, params, overrides, {
        unreadableAnswer: 'outcome',
        requiredFields: PAYMENT_FIELDS,
      }),
    );
  }

  /**
   * Reverse an authorization hold (`POST /api/integration/reverse-authorization`).
   * Never retried: the API does not read an `Idempotency-Key` here. A 2xx answer
   * that is not a JSON object holding a `data` object, has `success: false`, or has a `data`
   * object missing `invoice_id` or `paid_status` throws {@link GetpayinOutcomeUnknownError} with
   * the real status: check the invoice with {@link Payments.checkStatus} before you send it
   * again.
   */
  async reverseAuthorization(
    params: InvoiceRef,
    overrides?: SignalOverride,
  ): Promise<PaymentResult> {
    return this.mapPayment(
      await this.send<RawPayment, InvoiceRef>(PAYMENT_REVERSE_AUTHORIZATION, params, overrides, {
        unreadableAnswer: 'outcome',
        requiredFields: PAYMENT_FIELDS,
      }),
    );
  }

  /**
   * Query the current gateway status of an invoice
   * (`POST /api/integration/check-status`). This is a pure read despite being a
   * POST, so it is retried on transient failures. A 2xx answer that is not a JSON object
   * holding a `data` object throws a {@link GetpayinApiError} with the real status.
   */
  async checkStatus(params: InvoiceRef, overrides?: RequestOverrides): Promise<PaymentResult> {
    return this.mapPayment(
      await this.send<RawPayment, InvoiceRef>(PAYMENT_CHECK_STATUS, params, overrides, {
        replaySafe: true,
        unreadableAnswer: 'read',
      }),
    );
  }

  private async send<T, P extends object>(
    spec: EndpointSpec<P>,
    params: P,
    overrides?: RequestOverrides,
    transport?: {
      replaySafe?: boolean;
      unreadableAnswer?: UnreadableKind;
      requiredFields?: readonly string[];
    },
  ): Promise<T> {
    const body = buildSignedBody(spec, params, this.config.publicToken, this.config.hashToken);

    return execute<T>(this.config, {
      method: 'POST',
      path: spec.path,
      body,
      idempotencyKey: spec.idempotent === true ? overrides?.idempotencyKey : undefined,
      signal: overrides?.signal,
      replaySafe: transport?.replaySafe,
      unreadableAnswer: transport?.unreadableAnswer,
      requiredFields: transport?.requiredFields,
    });
  }

  private mapPayment(data: RawPayment): PaymentResult {
    return {
      invoiceId: data.invoice_id,
      paidStatus: data.paid_status,
      authCode: data.auth_code ?? null,
    };
  }
}
