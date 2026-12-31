import type { ResolvedConfig } from '../config';
import { GetpayinValidationError } from '../errors';
import { execute } from '../http';
import { RECURRING_CREATE } from '../internal/fieldOrders';
import { buildSignedBody } from '../internal/sign-request';
import { buildSignature, buildSignatureV2 } from '../signature';
import type {
  CancelMandateResult,
  CreateRecurringParams,
  CreateRecurringResult,
  MandateStatusResult,
  PayEarlyIntent,
  PayEarlyResult,
  PauseMandateResult,
  RequestOverrides,
  ResumeMandateResult,
} from '../types';

interface RawRecurringCreate {
  checkout_url: string;
  mandate_id: string;
  invoice_id: number;
  expires_at: string;
}

interface RawPayEarly {
  checkout_url: string;
  mandate_id: string;
  invoice_id: number;
  intent: PayEarlyIntent;
  amount: number;
  currency: string;
  cycle: number;
  expires_at: string;
}

interface RawMandateStatus {
  mandate_id: string;
  status: string;
  amount: number;
  completed_cycles: number;
  total_cycles: number | null;
  next_charge_at: string | null;
}

export class Recurring {
  constructor(private readonly config: ResolvedConfig) {}

  /**
   * Create a recurring mandate and return a checkout URL for the first
   * (setup) charge (`POST /api/v2/integration/recurring/init`). Pass
   * `idempotencyKey` (or `externalReference`) to make retries safe.
   */
  async create(
    params: CreateRecurringParams,
    overrides?: RequestOverrides,
  ): Promise<CreateRecurringResult> {
    const body = buildSignedBody(
      RECURRING_CREATE,
      params,
      this.config.publicToken,
      this.config.hashToken,
    );

    const data = await execute<RawRecurringCreate>(this.config, {
      method: 'POST',
      path: RECURRING_CREATE.path,
      body,
      idempotencyKey: overrides?.idempotencyKey,
      signal: overrides?.signal,
    });

    return {
      checkoutUrl: data.checkout_url,
      mandateId: data.mandate_id,
      invoiceId: data.invoice_id,
      expiresAt: String(data.expires_at),
    };
  }

  /** Query a mandate's status (`GET /api/v2/integration/recurring/{mandate}`). */
  async status(mandateId: string, overrides?: RequestOverrides): Promise<MandateStatusResult> {
    const data = await execute<RawMandateStatus>(this.config, {
      method: 'GET',
      path: this.mandatePath(mandateId),
      query: {
        token: this.config.publicToken,
        ...this.signMandate(mandateId, 'status'),
      },
      signal: overrides?.signal,
    });

    return {
      mandateId: data.mandate_id,
      status: data.status,
      amount: data.amount,
      completedCycles: data.completed_cycles,
      totalCycles: data.total_cycles ?? null,
      nextChargeAt: data.next_charge_at ?? null,
    };
  }

  /**
   * Open a checkout for an installment plan's early payment
   * (`POST /api/v2/integration/recurring/{mandate}/pay-early`): `'next'` pays the
   * next installment now, `'remaining'` pays everything still due. Send the payer
   * to `checkoutUrl`.
   *
   * Only the mandate id is signed; `intent` travels beside the signature. The call
   * carries no idempotency key, so the SDK does not retry it. Refused with 403
   * when installments are not enabled for the account, and with 422 when the
   * mandate is not an installment plan or the payment is not available now.
   */
  async payEarly(
    mandateId: string,
    intent: PayEarlyIntent,
    overrides?: Pick<RequestOverrides, 'signal'>,
  ): Promise<PayEarlyResult> {
    if (intent !== 'next' && intent !== 'remaining') {
      throw new GetpayinValidationError("`intent` must be 'next' or 'remaining'.", 'intent');
    }

    const data = await execute<RawPayEarly>(this.config, {
      method: 'POST',
      path: `${this.mandatePath(mandateId)}/pay-early`,
      body: { token: this.config.publicToken, intent, ...this.signMandate(mandateId, 'pay-early') },
      signal: overrides?.signal,
    });

    return {
      checkoutUrl: data.checkout_url,
      mandateId: data.mandate_id,
      invoiceId: data.invoice_id,
      intent: data.intent,
      amount: data.amount,
      currency: data.currency,
      cycle: data.cycle,
      expiresAt: String(data.expires_at),
    };
  }

  /** Cancel a mandate (`POST /api/v2/integration/recurring/{mandate}/cancel`). */
  async cancel(mandateId: string, overrides?: RequestOverrides): Promise<CancelMandateResult> {
    return this.action<CancelMandateResult>(mandateId, 'cancel', overrides);
  }

  /** Pause a mandate (`POST /api/v2/integration/recurring/{mandate}/pause`). */
  async pause(mandateId: string, overrides?: RequestOverrides): Promise<PauseMandateResult> {
    return this.action<PauseMandateResult>(mandateId, 'pause', overrides);
  }

  /** Resume a paused mandate (`POST /api/v2/integration/recurring/{mandate}/resume`). */
  async resume(mandateId: string, overrides?: RequestOverrides): Promise<ResumeMandateResult> {
    return this.action<ResumeMandateResult>(mandateId, 'resume', overrides);
  }

  private async action<T>(
    mandateId: string,
    action: string,
    overrides?: RequestOverrides,
  ): Promise<T> {
    return execute<T>(this.config, {
      method: 'POST',
      path: `${this.mandatePath(mandateId)}/${action}`,
      body: { token: this.config.publicToken, ...this.signMandate(mandateId, action) },
      signal: overrides?.signal,
    });
  }

  /**
   * The path of one mandate. A mandate id that is blank, not a string, `.` or `..` is refused with
   * {@link GetpayinValidationError} before anything is sent.
   */
  private mandatePath(mandateId: string): string {
    if (typeof mandateId !== 'string' || mandateId.trim() === '') {
      throw new GetpayinValidationError(
        'The mandate id is required and must be a non-empty string.',
        'mandateId',
      );
    }

    if (mandateId === '.' || mandateId === '..') {
      throw new GetpayinValidationError('The mandate id must not be "." or "..".', 'mandateId');
    }

    return `/api/v2/integration/recurring/${encodeURIComponent(mandateId)}`;
  }

  /**
   * Both signatures for a mandate call. The only signed value is the mandate id
   * from the URL, which the server reads untrimmed; version 2 binds it to the
   * route's operation name, so a signature for `status` is not valid for `cancel`.
   */
  private signMandate(mandateId: string, action: string): Record<string, string> {
    return {
      signature: buildSignature([mandateId], this.config.hashToken),
      signature_v2: buildSignatureV2(
        'request',
        { mandate: mandateId },
        this.config.hashToken,
        `integration.v2.recurring.${action}`,
      ),
    };
  }
}
