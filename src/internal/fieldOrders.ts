import type {
  AmountParams,
  ChargeTokenParams,
  CompleteAuthenticationParams,
  CreateInvoiceParams,
  CreateRecurringParams,
  CreateTokenizationParams,
  InvoiceRef,
  RevokeTokenParams,
  SetupAuthenticationParams,
  VccChargeParams,
} from '../types';

/**
 * The signed-field registry. Each entry lists the request fields for one
 * endpoint in the EXACT order they are concatenated into the HMAC signature
 * (the endpoint's documented field order, minus `token`/`signature`, and minus
 * `payment_mode` where noted). Getting this order right is the whole job of the
 * SDK.
 *
 * Rules encoded here, matching GetPayIn:
 *  - Absent optional fields (undefined/null at call time) are skipped entirely,
 *    contributing nothing to the body or the signature.
 *  - `signed: false` fields (payment_mode) are sent in the body but excluded
 *    from the signature.
 *  - `countryStateBlock` adds the per-country state fields after the field named
 *    by `countryStateAfter`: US -> us_state, postal_code; CA -> canada_state,
 *    postal_code.
 *  - `items` is signed after every other field, in both versions.
 *
 * Each spec is parameterised by the SDK request type it belongs to, so `sdk`
 * keys are checked against that interface: renaming a field on the params type
 * without updating this registry is a compile error rather than a silently
 * broken signature.
 */

/**
 * One request field: `sdk` is the camelCase key on the SDK request object (and
 * must exist on `P`), `wire` is the snake_case key sent over the wire, and
 * `signed` (default true) marks whether it contributes to the signature —
 * `false` for fields such as `payment_mode` that are sent but excluded.
 * `uppercase` marks a field the server upper-cases before it verifies, such as
 * the `tokens/init` currency, so the SDK signs and sends the upper-cased value.
 * `skipBlank` marks a field the server treats as not sent when it is empty
 * after trimming (`customer_id` on `init`): it is neither sent nor signed.
 * `items` marks the list of saved products a payment may carry: it is sent as a
 * list and signed one `product_id` and one `quantity` per entry, after every
 * other field.
 */
export interface FieldSpec<P> {
  sdk: keyof P & string;
  wire: string;
  signed?: boolean;
  uppercase?: boolean;
  skipBlank?: boolean;
  items?: boolean;
}

/**
 * One endpoint's signing contract: the `path`, the `operation` (the operation name
 * GetPayIn gives it, which version 2 signatures are bound to), the ordered
 * `fields`, and
 * `countryStateBlock`, which appends the per-country state fields
 * (us_state/canada_state + postal_code) right after the field named by
 * `countryStateAfter` (a wire name), or after the last field when none is named.
 * `idempotent` marks an endpoint that honors the `Idempotency-Key` header. Only
 * on those does a key make a request safe to retry, and only those are sent the
 * key: the server ignores it on settle, void and reverse, so sending one of
 * those again after a lost answer could act twice.
 */
export interface EndpointSpec<P> {
  method: 'POST';
  path: string;
  operation: string;
  fields: FieldSpec<P>[];
  countryStateBlock?: boolean;
  countryStateAfter?: string;
  idempotent?: boolean;
}

export const INVOICE_CREATE: EndpointSpec<CreateInvoiceParams> = {
  method: 'POST',
  idempotent: true,
  path: '/api/v2/integration/init',
  operation: 'integration.v2.init',
  fields: [
    { sdk: 'firstName', wire: 'first_name' },
    { sdk: 'lastName', wire: 'last_name' },
    { sdk: 'email', wire: 'email' },
    { sdk: 'orderTitle', wire: 'order_title' },
    { sdk: 'orderAmount', wire: 'order_amount' },
    { sdk: 'address', wire: 'address' },
    { sdk: 'city', wire: 'city' },
    { sdk: 'country', wire: 'country' },
    { sdk: 'state', wire: 'state' },
    { sdk: 'currency', wire: 'currency' },
    { sdk: 'redirectionUrl', wire: 'redirection_url' },
    { sdk: 'webhookUrl', wire: 'webhook_url' },
    { sdk: 'orderDetails', wire: 'order_details' },
    { sdk: 'customerId', wire: 'customer_id', skipBlank: true },
    { sdk: 'items', wire: 'items', items: true },
    { sdk: 'paymentMode', wire: 'payment_mode', signed: false },
    { sdk: 'iframe', wire: 'iframe', signed: false },
    { sdk: 'installmentsEnabled', wire: 'installments_enabled', signed: false },
    { sdk: 'installments', wire: 'installments', signed: false },
    { sdk: 'tokenize', wire: 'tokenize', signed: false },
    { sdk: 'tokenizationConsentText', wire: 'tokenization_consent_text', signed: false },
    { sdk: 'mode', wire: 'mode', signed: false },
    { sdk: 'externalReference', wire: 'external_reference', signed: false },
    { sdk: 'returnState', wire: 'return_state', signed: false },
  ],
};

const INVOICE_ID_FIELD: FieldSpec<InvoiceRef> = { sdk: 'invoiceId', wire: 'invoice_id' };

export const PAYMENT_VOID: EndpointSpec<InvoiceRef> = {
  method: 'POST',
  path: '/api/integration/void',
  operation: 'integration.void',
  fields: [INVOICE_ID_FIELD],
};

export const PAYMENT_REFUND: EndpointSpec<AmountParams> = {
  method: 'POST',
  idempotent: true,
  path: '/api/integration/refund',
  operation: 'integration.refund',
  fields: [INVOICE_ID_FIELD, { sdk: 'amount', wire: 'amount' }],
};

export const PAYMENT_SETTLE: EndpointSpec<AmountParams> = {
  method: 'POST',
  path: '/api/integration/settle',
  operation: 'integration.settle',
  fields: [INVOICE_ID_FIELD, { sdk: 'amount', wire: 'amount' }],
};

export const PAYMENT_REVERSE_AUTHORIZATION: EndpointSpec<InvoiceRef> = {
  method: 'POST',
  path: '/api/integration/reverse-authorization',
  operation: 'integration.reverse-authorization',
  fields: [INVOICE_ID_FIELD],
};

export const PAYMENT_CHECK_STATUS: EndpointSpec<InvoiceRef> = {
  method: 'POST',
  path: '/api/integration/check-status',
  operation: 'integration.check-status',
  fields: [INVOICE_ID_FIELD],
};

export const VCC_CHARGE: EndpointSpec<VccChargeParams> = {
  method: 'POST',
  idempotent: true,
  path: '/api/v2/integration/vcc/charge',
  operation: 'integration.v2.vcc.charge',
  countryStateBlock: true,
  countryStateAfter: 'city',
  fields: [
    { sdk: 'firstName', wire: 'first_name' },
    { sdk: 'lastName', wire: 'last_name' },
    { sdk: 'email', wire: 'email' },
    { sdk: 'phone', wire: 'phone' },
    { sdk: 'currencyId', wire: 'currency_id' },
    { sdk: 'price', wire: 'price' },
    { sdk: 'product', wire: 'product' },
    { sdk: 'referenceNumber', wire: 'reference_number' },
    { sdk: 'cardNumber', wire: 'card_number' },
    { sdk: 'cardExpiryMonth', wire: 'card_expiry_month' },
    { sdk: 'cardExpiryYear', wire: 'card_expiry_year' },
    { sdk: 'cardCvv', wire: 'card_cvv' },
    { sdk: 'country', wire: 'country' },
    { sdk: 'address', wire: 'address' },
    { sdk: 'city', wire: 'city' },
    { sdk: 'items', wire: 'items', items: true },
  ],
};

/**
 * Opens a hosted card tokenization. No card data is sent: the payer enters the
 * card on GetPayIn's checkout. Every field is signed, in the documented field order.
 * The server upper-cases `currency` before it checks the signature, so the SDK
 * does too.
 */
export const TOKENIZATION_CREATE: EndpointSpec<CreateTokenizationParams> = {
  method: 'POST',
  path: '/api/v2/integration/tokens/init',
  operation: 'integration.v2.tokens.init',
  fields: [
    { sdk: 'firstName', wire: 'first_name' },
    { sdk: 'lastName', wire: 'last_name' },
    { sdk: 'email', wire: 'email' },
    { sdk: 'customerReference', wire: 'customer_reference' },
    { sdk: 'externalReference', wire: 'external_reference' },
    { sdk: 'orderTitle', wire: 'order_title' },
    { sdk: 'currency', wire: 'currency', uppercase: true },
    { sdk: 'redirectionUrl', wire: 'redirection_url' },
    { sdk: 'webhookUrl', wire: 'webhook_url' },
  ],
};

/**
 * Charges a stored card. The fields sign in the documented field order: the billing
 * block, the per-country state fields right after `city`, then the payer-device
 * and 3-D Secure fields, then `items` last.
 */
export const CARD_CHARGE: EndpointSpec<ChargeTokenParams> = {
  method: 'POST',
  idempotent: true,
  path: '/api/v2/integration/tokens/charge',
  operation: 'integration.v2.tokens.charge',
  countryStateBlock: true,
  countryStateAfter: 'city',
  fields: [
    { sdk: 'cardToken', wire: 'card_token' },
    { sdk: 'initiator', wire: 'initiator' },
    { sdk: 'firstName', wire: 'first_name' },
    { sdk: 'lastName', wire: 'last_name' },
    { sdk: 'email', wire: 'email' },
    { sdk: 'currency', wire: 'currency' },
    { sdk: 'price', wire: 'price' },
    { sdk: 'product', wire: 'product' },
    { sdk: 'referenceNumber', wire: 'reference_number' },
    { sdk: 'country', wire: 'country' },
    { sdk: 'address', wire: 'address' },
    { sdk: 'city', wire: 'city' },
    { sdk: 'cvv', wire: 'cvv' },
    { sdk: 'customerIp', wire: 'customer_ip' },
    { sdk: 'userAgent', wire: 'user_agent' },
    { sdk: 'deviceFingerprintId', wire: 'device_fingerprint_id' },
    { sdk: 'authenticationReturnUrl', wire: 'authentication_return_url' },
    { sdk: 'authenticationChallenge', wire: 'authentication_challenge' },
    { sdk: 'authenticationReferenceId', wire: 'authentication_reference_id' },
    { sdk: 'items', wire: 'items', items: true },
  ],
};

/** The first step of a 3-D Secure charge: profile the payer's device. Nothing is charged. */
export const CARD_AUTHENTICATION_SETUP: EndpointSpec<SetupAuthenticationParams> = {
  method: 'POST',
  path: '/api/v2/integration/tokens/authentication/setup',
  operation: 'integration.v2.tokens.authentication.setup',
  fields: [
    { sdk: 'cardToken', wire: 'card_token' },
    { sdk: 'reference', wire: 'reference' },
  ],
};

/** The last step of a 3-D Secure charge: finish the charge the issuer paused. */
export const CARD_AUTHENTICATION_COMPLETE: EndpointSpec<CompleteAuthenticationParams> = {
  method: 'POST',
  path: '/api/v2/integration/tokens/authentication/complete',
  operation: 'integration.v2.tokens.authentication.complete',
  fields: [
    { sdk: 'cardToken', wire: 'card_token' },
    { sdk: 'invoiceId', wire: 'invoice_id' },
    { sdk: 'authenticationTransactionId', wire: 'authentication_transaction_id' },
  ],
};

export const CARD_REVOKE: EndpointSpec<RevokeTokenParams> = {
  method: 'POST',
  path: '/api/v2/integration/tokens/revoke',
  operation: 'integration.v2.tokens.revoke',
  fields: [{ sdk: 'cardToken', wire: 'card_token' }],
};

export const RECURRING_CREATE: EndpointSpec<CreateRecurringParams> = {
  method: 'POST',
  idempotent: true,
  path: '/api/v2/integration/recurring/init',
  operation: 'integration.v2.recurring.init',
  fields: [
    { sdk: 'firstName', wire: 'first_name' },
    { sdk: 'lastName', wire: 'last_name' },
    { sdk: 'email', wire: 'email' },
    { sdk: 'orderTitle', wire: 'order_title' },
    { sdk: 'orderAmount', wire: 'order_amount' },
    { sdk: 'currency', wire: 'currency' },
    { sdk: 'cadenceInterval', wire: 'cadence_interval' },
    { sdk: 'cadenceCount', wire: 'cadence_count' },
    { sdk: 'totalCycles', wire: 'total_cycles' },
    { sdk: 'endDate', wire: 'end_date' },
    { sdk: 'consentText', wire: 'consent_text' },
    { sdk: 'externalReference', wire: 'external_reference' },
    { sdk: 'redirectionUrl', wire: 'redirection_url' },
    { sdk: 'webhookUrl', wire: 'webhook_url' },
  ],
};
