import { coerceToString } from './coerce';
import type { ResolvedConfig } from './config';
import { hasValidCoreShape } from './internal/core-fields';
import { GetpayinSignatureError } from './errors';
import { resolveHashToken } from './internal/hash-token';
import { buildSignature, buildSignatureV2, signaturesEqual } from './signature';
import type { WebhookEvent, WebhookPayload } from './types';

/** Always-signed webhook fields, in concatenation order (null renders as ''). */
const ALWAYS_SIGNED = ['success', 'invoice_id', 'invoice_status', 'message'] as const;

/**
 * Fields a webhook carries that neither signature covers. The server removes
 * these before it signs, so a version 2 check must leave them out too, and a
 * receiver must not treat any of them as authenticated.
 */
const UNSIGNED = [
  'signature',
  'signature_v2',
  'event_triggered_at',
  'timezone',
  'auth_code',
  'refund_amount',
  'refund_currency',
] as const;

/**
 * The names a webhook field can have: lowercase letters, digits and underscores.
 * A version 2 signature is a list of `name=value` lines, so a name holding an
 * equals sign or a line break could stand in for several fields at once.
 */
const FIELD_NAME = /^[a-z0-9_]+$/;

/** Fields every version 2 delivery carries, because the verified event exposes them. */
const REQUIRED_V2 = ['event', ...ALWAYS_SIGNED] as const;

/**
 * The fields a recurring mandate adds, in the order they are signed.
 *
 * ⚠️ Membership here is an EITHER/OR, not an additive safety net. A block is
 * appended only when its leading field is present, and each field inside it is
 * signed only when the payload carries it.
 *
 * GetPayIn signs every field of a webhook except a short list of exceptions
 * (`signature`, `signature_v2` and the fields in `UNSIGNED`). `auth_code` is one
 * of those exceptions, which is why it is deliberately absent from this list.
 *
 * Therefore, for any new field:
 *   - GetPayIn signs it          -> it MUST be listed here, in the signed order
 *   - GetPayIn sends it unsigned -> it MUST NOT be listed here
 *
 * Getting it backwards breaks verification for every webhook carrying the field,
 * in either direction. Fields outside both lists are ignored entirely, so
 * unrelated payload additions are safe.
 */
const MANDATE_SIGNED = ['mandate_id', 'external_reference', 'subscription_status'] as const;

/**
 * The fields a card-token event adds, in the order they are signed.
 *
 * `card_token.created` and `card_token.failed` are the only events that carry a
 * tokenization, and both are on by default for every integration. The values
 * are `tokenization_id` and `external_reference` first, then the card's
 * details, which are present only when the card was actually saved, so a failed
 * tokenization signs the first two alone.
 *
 * Order matters because version 1 signs the values in a fixed sequence: on an
 * event with no mandate, `external_reference` is signed AFTER `tokenization_id`,
 * not at the position it holds on a subscription event.
 */
const TOKENIZATION_SIGNED = [
  'tokenization_id',
  'external_reference',
  'card_token',
  'card_brand',
  'card_last4',
  'card_exp_month',
  'card_exp_year',
] as const;

/**
 * Options for {@link Webhooks.verify}. `hashToken` overrides the client's
 * hashToken (e.g. when verifying a webhook for a different integration). It
 * must be a non-empty string, or `verify` and `isValid` throw
 * `GetpayinValidationError`.
 */
export interface VerifyOptions {
  hashToken?: string;
  /**
   * A webhook that carries no `signature_v2` is refused unless this is `false`,
   * which falls back to the version 1 signature. Version 1 does not cover the
   * event name, so leave this on unless your integration does not send
   * version 2.
   */
  requireSignatureV2?: boolean;
}

/**
 * Verifies the webhooks GetPayin delivers to your server.
 *
 * Every delivery carries two signatures. `signature_v2` signs each field by
 * name together with the event name, under the `webhook` context, so the event
 * name is authenticated. `signature` (version 1) does not
 * cover the event name; it is checked only when `signature_v2` is absent and
 * you pass `requireSignatureV2: false`, and then only against the exact shape
 * the server sends.
 */
export class Webhooks {
  constructor(private readonly config: ResolvedConfig) {}

  /**
   * Verify an inbound webhook and return the parsed event. Accepts the parsed
   * JSON body or the raw string. Throws {@link GetpayinSignatureError} if the
   * body is not a JSON object or valid JSON, or if the signature is missing or does not
   * match. Throws `GetpayinValidationError` when the `hashToken` option is
   * empty or not a string.
   *
   * A payload must carry `signature_v2` and it must verify, unless you pass
   * `requireSignatureV2: false`. With that option, a payload with no
   * `signature_v2` is checked against `signature`; that result has
   * `signatureVersion` 1, leaves `event` undefined (the name is not
   * authenticated by version 1, see `unverifiedEvent`) and vouches only for
   * `success`, `invoiceId` and `invoiceStatus`; `message` is on
   * `unverifiedMessage`. A payload that carries `signature_v2` is never checked
   * against version 1.
   *
   * GetPayIn webhook signatures carry no timestamp. Keep your own record of the
   * deliveries you handled. `invoice.refunded` arrives once for each partial
   * refund: match it against your own refund records instead of dropping it as
   * a repeat.
   */
  verify(payload: WebhookPayload | string, options?: VerifyOptions): WebhookEvent {
    const hashToken = resolveHashToken(options?.hashToken, this.config.hashToken);
    const parsed = this.parse(payload);
    const providedV2 = parsed.signature_v2;

    if (providedV2 !== undefined && providedV2 !== null) {
      if (typeof providedV2 !== 'string' || providedV2 === '') {
        throw new GetpayinSignatureError('Webhook payload has an empty signature_v2.');
      }

      if (!signaturesEqual(this.computeSignatureV2(parsed, hashToken), providedV2)) {
        throw new GetpayinSignatureError();
      }

      return this.toEvent(parsed);
    }

    if (options?.requireSignatureV2 !== false) {
      throw new GetpayinSignatureError('Webhook payload is missing signature_v2.');
    }

    const provided = parsed.signature;

    if (typeof provided !== 'string' || provided === '') {
      throw new GetpayinSignatureError('Webhook payload is missing a signature.');
    }

    this.assertVersionOneShape(parsed);

    if (!signaturesEqual(this.computeSignature(parsed, hashToken), provided)) {
      throw new GetpayinSignatureError();
    }

    return this.toLegacyEvent(parsed);
  }

  /** Non-throwing variant of {@link verify}. */
  isValid(payload: WebhookPayload | string, options?: VerifyOptions): boolean {
    try {
      this.verify(payload, options);

      return true;
    } catch (error) {
      if (error instanceof GetpayinSignatureError) {
        return false;
      }

      throw error;
    }
  }

  private computeSignature(payload: WebhookPayload, hashToken: string): string {
    return buildSignature(this.signedValues(payload), hashToken);
  }

  /**
   * The version 2 signature of a payload, rebuilt the way GetPayIn builds it:
   * every field the payload carries except the unsigned ones, with the event
   * name among them, under the `webhook` context.
   *
   * GetPayIn signs a whole payload except a fixed list. A field that GetPayIn
   * did not sign and that is not on that list makes the check fail, which is the
   * safe direction: a payload with an added field does not verify. A value that is not a
   * scalar cannot have been signed and fails the same way.
   *
   * Every name must be a plain field name, and the fields the verified event
   * exposes must all be present, so a payload cannot be reshaped into one that
   * lacks a field yet still hashes to the same text. The fields are collected on
   * an object with no prototype, so a key such as `__proto__` is kept as a
   * field and not dropped.
   */
  private computeSignatureV2(payload: WebhookPayload, hashToken: string): string {
    const fields: Record<string, string> = Object.create(null) as Record<string, string>;

    for (const key of Object.keys(payload)) {
      if (!FIELD_NAME.test(key)) {
        throw new GetpayinSignatureError('Webhook payload has a field with an invalid name.');
      }

      if ((UNSIGNED as readonly string[]).includes(key)) {
        continue;
      }

      const value = payload[key];

      if (value !== null && value !== undefined && typeof value === 'object') {
        throw new GetpayinSignatureError(`Webhook field "${key}" is not a scalar value.`);
      }

      fields[key] = coerceToString(value);
    }

    for (const key of REQUIRED_V2) {
      if (!Object.prototype.hasOwnProperty.call(payload, key)) {
        throw new GetpayinSignatureError(`Webhook payload is missing "${key}".`);
      }
    }

    return buildSignatureV2('webhook', fields, hashToken);
  }

  /**
   * Refuse a payload that does not have the shape the server sends before a
   * version 1 signature is even compared.
   *
   * Version 2 binds each value to its field and to the event, so the SDK trusts
   * more fields under it. Under version 1 the core fields are pinned to their
   * real shapes: `success` is one digit, `invoice_id` is digits, and
   * `invoice_status` is one of a closed list.
   */
  private assertVersionOneShape(payload: WebhookPayload): void {
    const valid = hasValidCoreShape({
      success: payload.success,
      invoiceId: payload.invoice_id,
      invoiceStatus: payload.invoice_status,
      message: payload.message,
    });

    if (!valid) {
      throw new GetpayinSignatureError('Webhook payload does not have the expected shape.');
    }
  }

  /**
   * The version 1 signed values in signing order.
   *
   * Values come in whole blocks: the mandate fields when the invoice belongs to
   * one, the tokenization fields when the event is about a card. A field keeps
   * the position where it first appears. A block is therefore gated on its own
   * leading field rather than on the individual fields inside it:
   * `external_reference` belongs to whichever block introduced it, and is never
   * signed twice.
   *
   * When no block carried it, an invoice opened with an `external_reference`
   * has it signed after everything else, so it follows `message` on a plain
   * invoice event.
   */
  private signedValues(payload: WebhookPayload): string[] {
    const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(payload, key);
    const keys: string[] = [...ALWAYS_SIGNED];

    for (const block of [MANDATE_SIGNED, TOKENIZATION_SIGNED]) {
      if (!has(block[0])) {
        continue;
      }

      for (const key of block) {
        if (has(key) && !keys.includes(key)) {
          keys.push(key);
        }
      }
    }

    if (has('external_reference') && !keys.includes('external_reference')) {
      keys.push('external_reference');
    }

    return keys.map((key) => coerceToString(payload[key]));
  }

  private parse(payload: WebhookPayload | string): WebhookPayload {
    let parsed: unknown = payload;

    if (typeof payload === 'string') {
      try {
        parsed = JSON.parse(payload);
      } catch (error) {
        throw new GetpayinSignatureError('Webhook payload is not valid JSON.', { cause: error });
      }
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new GetpayinSignatureError('Webhook payload is not a JSON object.');
    }

    return parsed as WebhookPayload;
  }

  /**
   * The event for a payload whose version 2 signature verified. Every field of
   * the payload that the signature covers is authenticated, the event name
   * included. `eventTriggeredAt`, `timezone`, `authCode`, `refundAmount` and
   * `refundCurrency` are delivered outside the signature and are not.
   */
  private toEvent(payload: WebhookPayload): WebhookEvent {
    return {
      signatureVersion: 2,
      event: payload.event,
      eventTriggeredAt: payload.event_triggered_at,
      timezone: payload.timezone,
      success: Number(payload.success) === 1,
      invoiceId: payload.invoice_id,
      invoiceStatus: payload.invoice_status,
      message: payload.message ?? null,
      authCode: payload.auth_code ?? null,
      refundAmount: payload.refund_amount,
      refundCurrency: payload.refund_currency,
      mandateId: payload.mandate_id,
      externalReference: payload.external_reference,
      subscriptionStatus: payload.subscription_status,
      tokenizationId: payload.tokenization_id,
      cardToken: payload.card_token,
      cardBrand: payload.card_brand,
      cardLast4: payload.card_last4,
      cardExpMonth: payload.card_exp_month,
      cardExpYear: payload.card_exp_year,
      raw: payload,
    };
  }

  /**
   * The event for a payload that only a version 1 signature vouched for. Only
   * `success`, `invoiceId` and `invoiceStatus` are trusted, because their shapes
   * are fixed. Version 2 binds each value to its field and to the event, so the
   * SDK trusts more fields under it: `message`, the fields after it (a
   * reference, a mandate or card detail) and the event name are not trusted
   * here. The claimed event name is on `unverifiedEvent` and the
   * claimed message on `unverifiedMessage`; the rest stay on `raw`.
   */
  private toLegacyEvent(payload: WebhookPayload): WebhookEvent {
    return {
      signatureVersion: 1,
      unverifiedEvent: payload.event,
      success: Number(payload.success) === 1,
      invoiceId: Number(payload.invoice_id),
      invoiceStatus: payload.invoice_status,
      unverifiedMessage: payload.message ?? null,
      raw: payload,
    };
  }
}
