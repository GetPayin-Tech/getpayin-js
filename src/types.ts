/** A monetary/numeric value. Pass a string to control the exact wire form. */
export type Numeric = number | string;

/**
 * A string union that still accepts any string, giving editor autocomplete for
 * the common values without rejecting others the API may accept.
 */
export type CurrencyCode = 'EGP' | 'USD' | 'EUR' | (string & {});

export type CadenceInterval = 'day' | 'week' | 'month' | 'year';

export type StoredCredentialInitiator = 'merchant' | 'customer';

/**
 * Per-call overrides accepted by mutating resource methods. `signal` is an abort
 * signal combined with the client timeout.
 *
 * `idempotencyKey` is sent as the `Idempotency-Key` header, at most 64 characters
 * of printable ASCII (the SDK refuses any other key before sending). What the server does with a
 * reused key depends on the call:
 *
 * - `invoices.create`, `cards.charge` and `vcc.charge`: the same key with the same
 *   request returns the first payment. With a different request, a newer
 *   integration refuses it with 422 under `idempotency_key`
 *   (`GetpayinIdempotencyKeyError`); an older integration gets the first payment
 *   back whatever the request. Send a new key for every new payment, whichever
 *   kind of integration you have.
 * - `payments.refund` and `recurring.create`: a key or reference reused with
 *   different terms is refused with 409 (`GetpayinConflictError`).
 * - `products.create` and `customers.create`: the same key with the same request
 *   returns the first record. With a different request it is always refused with
 *   422 under `idempotency_key` (`GetpayinIdempotencyKeyError`). Left out, the SDK
 *   makes a key for the call and reuses it on every retry, so a create that timed
 *   out is retried without making a second record.
 * - The SDK retries a call on a timeout, a 429 or a 5xx in two cases: a read
 *   (every GET, and `payments.checkStatus`, which needs no key), and a call
 *   whose endpoint honors the key and that carries one: `invoices.create`,
 *   `vcc.charge`, `cards.charge`, `payments.refund`, `recurring.create`,
 *   `products.create` and `customers.create`. `payments.settle`, `payments.void`
 *   and `payments.reverseAuthorization` take no key and are never retried,
 *   because the API does not read one there and sending one again could act twice. A
 *   payment with no key is never retried.
 */
export interface RequestOverrides {
  idempotencyKey?: string;
  signal?: AbortSignal;
}

/**
 * Billing address fields. `country` is an ISO 3166-1 alpha-2 code and is matched without regard
 * to case; it is upper-cased before the request is signed and sent.
 *
 * `usState` and `postalCode` are **required** when the country is `US`, `canadaState` and
 * `postalCode` when it is `CA`, and the SDK throws {@link GetpayinValidationError} rather than
 * send the charge without them — the issuer checks both against the card, and an address it
 * cannot verify can lose a payment it would otherwise have approved. They are optional on this
 * type because a `country` typed as `string` satisfies every arm of a union, so TypeScript cannot
 * express the requirement; {@link UsBillingAddress} and {@link CaBillingAddress} state it for a
 * caller who knows the country at compile time.
 */
export interface BillingAddress {
  country: string;
  address: string;
  city: string;
  usState?: string;
  canadaState?: string;
  postalCode?: string;
}

/** A United States billing address, with the two fields the gateway requires for it. */
export interface UsBillingAddress extends BillingAddress {
  country: 'US';
  usState: string;
  postalCode: string;
}

/** A Canadian billing address, with the two fields the gateway requires for it. */
export interface CaBillingAddress extends BillingAddress {
  country: 'CA';
  canadaState: string;
  postalCode: string;
}

/**
 * A saved product to charge, and how many of it. `productId` is the `id` the
 * products endpoints return, at most 64 characters. `quantity` is a whole number
 * from 1 to 10000.
 */
export interface PaymentItem {
  productId: string;
  quantity: number;
}

/** The fields `invoices.create` takes whichever way the payer and the amount are given. */
export interface CreateInvoiceBase {
  address?: string;
  city?: string;
  country?: string;
  state?: string;
  redirectionUrl?: string;
  webhookUrl?: string;
  orderDetails?: string;
  paymentMode?: string;
  iframe?: boolean | number;
  installmentsEnabled?: boolean;
  installments?: number;
  tokenize?: boolean;
  tokenizationConsentText?: string;
  mode?: 'redirect' | 'fields';
  externalReference?: string;
  returnState?: string;
}

/**
 * Who pays: a saved customer (`customerId`, with the name and email optional and
 * unused), or a payer described by `firstName`, `lastName` and `email`, all three
 * required.
 */
export type InvoicePayer =
  | { customerId?: undefined; firstName: string; lastName: string; email: string }
  | { customerId: string; firstName?: string; lastName?: string; email?: string };

/**
 * What is charged: an order (`orderTitle`, `orderAmount` and `currency`), or saved
 * products (`items`). With `items`, `orderTitle` and `orderAmount` are refused and
 * `currency` is optional: the products' currency is used, and when you send one
 * it must be that currency.
 */
export type InvoiceCharge =
  | {
      items?: undefined;
      orderTitle: string;
      orderAmount: Numeric;
      currency: CurrencyCode;
    }
  | {
      items: PaymentItem[];
      orderTitle?: undefined;
      orderAmount?: undefined;
      currency?: CurrencyCode;
    };

/**
 * Parameters for `invoices.create`. `redirectionUrl` and `webhookUrl` must be
 * HTTPS URLs on the integration's registered domain; `paymentMode`, `iframe`,
 * `tokenize`, `tokenizationConsentText`, `installmentsEnabled`, `installments`
 * and `mode` are optional passthroughs that are sent to the API but excluded from
 * the signature. Set `iframe: true` to have the API return a checkout suitable
 * for embedding.
 *
 * Pass `customerId`, the `id` of a customer you saved with `customers.create`, to
 * make the payment that customer's: `firstName`, `lastName` and `email` are then
 * optional and the customer's own are used. A blank `customerId` counts as not
 * sent. Without one, the three are required and the SDK throws
 * {@link GetpayinValidationError} naming the one that is missing.
 *
 * Pass `items`, 1 to 50 saved products with a quantity each, instead of
 * `orderTitle`, `orderAmount` and `currency`. The amount is the sum of price times
 * quantity, in the products' hundredths of the major unit, and the checkout title is built from
 * the product names. Every product must be priced in one currency.
 *
 * Set `tokenize: true` to keep the payer's card as well as charging it. The
 * payment is unchanged: one checkout, one authorization, the same invoice
 * webhooks, and the card is saved from that same authorization, so there is
 * no second hold and no second visit. The payer ticks a "save my card" consent
 * on the checkout; it governs the card, not the sale, so leaving it unticked
 * still completes the payment and simply keeps no card. Charge the stored card
 * later with `cards.charge`. With `mode: 'fields'` the payer ticks no box of
 * ours, so `tokenizationConsentText`, the exact wording you showed them, is
 * required, up to 2000 characters.
 *
 * Set `mode: 'fields'` to collect the card on your own page instead. The result
 * then carries a `fields` block whose `clientToken` drives
 * `@getpayin/getpayin/fields`. It needs a registered origin, and it moves you
 * from PCI SAQ A to SAQ A-EP because your page owns the form; wallets and
 * saving a card stay on `checkoutUrl`.
 *
 * Set `installmentsEnabled: true` with `installments`, a whole number from 2 to
 * 24, to offer the payment in installments.
 *
 * `externalReference` is your own id for the order, up to 255 characters. It comes
 * back on every webhook and return link for the payment, inside their signatures,
 * so you can find the order without keeping the invoice id. It is not a
 * deduplication key: several payments may carry one reference.
 *
 * `returnState` is a value you choose, up to 128 letters, digits, `-` and `_`.
 * It is returned unchanged as `state` on the return link, outside the signatures,
 * so make it hard to guess and check it with `returnLinks.verify`'s
 * `expectedState`. It is the one value the SDK never trims.
 *
 * Because they are outside the signature, adopting any of them does not change
 * the string an existing integration signs.
 */
export type CreateInvoiceParams = CreateInvoiceBase & InvoicePayer & InvoiceCharge;

/**
 * The ways to complete a payment that `invoices.create` hands back.
 *
 * `externalReference` is present when the call sent one, as the server stored it.
 *
 * `tokenizationId` is present only when the call asked to keep the payer's card
 * (`tokenize: true`) and the account is allowed to. It names the run opened
 * against this payment; the card itself arrives on the `card_token.created`
 * webhook once the payment is approved, and a run that ends without one raises
 * `card_token.failed`. Correlate either to this order by `invoiceId`.
 */
export interface CreateInvoiceResult {
  checkoutUrl: string;
  invoiceId: number;
  expiresAt: string;
  externalReference?: string;
  tokenizationId?: string;
  fields?: HostedFieldsHandoff;
}

/**
 * What a `mode: 'fields'` call returns for the browser half.
 *
 * `clientToken` is safe to put in the page: it names this one payment and nothing else, which is
 * what stops a token lifted from one checkout being pointed at another. Pass it to `loadFields`
 * from `@getpayin/getpayin/fields`. The `hashToken` must never reach the browser.
 *
 * `checkoutUrl` comes back whatever the mode and stays the fallback — for wallets, which hosted
 * fields cannot offer, and for any browser that cannot run the fields.
 */
export interface HostedFieldsHandoff {
  clientToken: string;
  sdkUrl: string;
  origin: string;
  expiresAt: string;
}

export interface InvoiceRef {
  invoiceId: Numeric;
}

export interface AmountParams extends InvoiceRef {
  amount: Numeric;
}

export interface PaymentResult {
  invoiceId: number;
  paidStatus: string;
  authCode: string | null;
}

export interface RefundResult extends PaymentResult {
  refundAmount: number | null;
}

/** The fields `vcc.charge` takes whichever way the amount is given. */
export interface VccChargeBase extends BillingAddress {
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  referenceNumber?: string;
  cardNumber: string;
  cardExpiryMonth: Numeric;
  cardExpiryYear: Numeric;
  cardCvv?: string;
}

/** What is charged: a price and a product name, or saved products. */
export type VccChargeAmount =
  | {
      items?: undefined;
      currencyId: Numeric;
      price: Numeric;
      product: string;
    }
  | {
      items: PaymentItem[];
      currencyId?: Numeric;
      price?: undefined;
      product?: undefined;
    };

/**
 * Parameters for `vcc.charge`. Pass `items`, 1 to 50 saved products with a
 * quantity each, instead of `price` and `product`: the amount is the sum of price
 * times quantity, the products' currency is used, and a `currencyId` you send
 * must be that currency's id. As for any `vcc.charge`, no customer fees are added.
 */
export type VccChargeParams = VccChargeBase & VccChargeAmount;

export interface VccChargeResult {
  invoiceId: number;
  invoiceNumber: string;
  /**
   * The invoice total in hundredths of the currency's major unit, for every
   * currency: the `price` you send times 100, or the total of the `items`. No
   * customer fees are added on `vcc.charge`. The SDK returns it as the server sent
   * it, without converting.
   */
  amount: number;
  currency: string;
  paidStatus: string;
}

/**
 * Parameters for `cards.createTokenization`, which opens a hosted card tokenization.
 *
 * The payer enters their card on GetPayIn's checkout, so no card number, expiry or
 * security code ever reaches your server, your logs or this request. The card is
 * authorized for one unit of `currency` to prove it is live and the hold is released
 * straight away; the payer is not charged.
 *
 * `externalReference` is your own id for this tokenization (up to 255 characters). It
 * comes back on the `card_token.created` webhook, and it makes a repeated call safe:
 * the same reference returns the run already opened for it, and once that run has
 * produced a card, the same card, rather than putting a second hold on the payer.
 *
 * `currency` is the currency of the verification hold. Left out, it is your own
 * account currency. Any case is accepted and it is sent in upper case.
 *
 * `redirectionUrl` and `webhookUrl` must be HTTPS addresses on the integration's
 * registered domain. Omitted, the integration's configured addresses are used.
 */
export interface CreateTokenizationParams {
  firstName: string;
  lastName: string;
  email?: string;
  customerReference?: string;
  externalReference?: string;
  orderTitle?: string;
  currency?: CurrencyCode;
  redirectionUrl?: string;
  webhookUrl?: string;
}

/**
 * A hosted tokenization that has been opened. Send the payer to `tokenizationUrl`
 * before `expiresAt`.
 *
 * `status` is `pending` until the payer finishes, then `completed` or `failed`. A
 * repeated call whose `externalReference` already produced a card answers
 * `completed` with its `cardToken`; otherwise `cardToken` is null.
 *
 * Take the card from the `card_token.created` webhook, which is signed.
 *
 * `verificationAmount` is the hold in minor units, so `100` is 1.00 of
 * `verificationCurrency`.
 */
export interface CreateTokenizationResult {
  tokenizationId: string;
  tokenizationUrl: string;
  verificationAmount: number;
  verificationCurrency: string;
  externalReference: string | null;
  status: string;
  cardToken: string | null;
  expiresAt: string;
}

/**
 * The fields `cards.charge` takes whichever way the amount and the 3-D Secure
 * step are given. The cardholder name and the billing address are optional: left
 * out, the charge uses the customer stored with the card. When you send a
 * `country`, a United States or Canadian one still needs its state and postal
 * code.
 *
 * `cvv` is the card's security code, 3 or 4 digits, for a charge the payer is
 * present for. It is sent to the gateway for this one charge and never stored.
 * `customerIp`, `userAgent` and `deviceFingerprintId` describe the payer's device
 * for fraud screening: send what you know of the payer's own, not your server's.
 */
export interface ChargeTokenBase extends Partial<BillingAddress> {
  cardToken: string;
  initiator: StoredCredentialInitiator;
  firstName?: string;
  lastName?: string;
  email?: string;
  referenceNumber?: string;
  cvv?: string;
  customerIp?: string;
  userAgent?: string;
  deviceFingerprintId?: string;
}

/** What is charged: a price and a product name, or saved products. */
export type ChargeAmount =
  | {
      items?: undefined;
      currency: CurrencyCode;
      price: Numeric;
      product: string;
    }
  | {
      items: PaymentItem[];
      currency?: CurrencyCode;
      price?: undefined;
      product?: undefined;
    };

/** A charge that asks for no 3-D Secure step. */
export interface ChargeWithoutAuthentication {
  authenticationReturnUrl?: undefined;
  authenticationReferenceId?: undefined;
  authenticationChallenge?: undefined;
}

/**
 * A charge that asks for 3-D Secure. `authenticationReferenceId` is the
 * `referenceId` that `cards.setupAuthentication` returned after the payer's
 * browser collected the device data, and `authenticationReturnUrl` is where the
 * issuer sends the payer back to. They go together. `authenticationChallenge`
 * is `'preference'` to ask the issuer to challenge the payer or `'mandate'` to
 * require it; the issuer may still decide otherwise.
 */
export interface ChargeWithAuthentication {
  authenticationReturnUrl: string;
  authenticationReferenceId: string;
  authenticationChallenge?: 'preference' | 'mandate';
}

/**
 * Parameters for `cards.charge`. Pass `items`, 1 to 50 saved products with a
 * quantity each, instead of `price`, `product` and `currency`: the amount is the
 * sum of price times quantity, the products' currency is used, and a `currency`
 * you send must be that currency.
 *
 * To ask for 3-D Secure, call `cards.setupAuthentication` first and pass its
 * `referenceId` and a return URL; see {@link ChargeWithAuthentication}.
 */
export type ChargeTokenParams = ChargeTokenBase &
  ChargeAmount &
  (ChargeWithoutAuthentication | ChargeWithAuthentication);

export interface ChargeTokenResult {
  requiresAuthentication: false;
  invoiceId: number;
  invoiceNumber: string;
  /**
   * The invoice total in hundredths of the currency's major unit, for every
   * currency: the `price` you send times 100, or the total of the `items`. It
   * includes any fees your account passes on to the customer, on `cards.charge` and
   * on `cards.completeAuthentication`. The SDK returns it as the server sent it,
   * without converting.
   */
  amount: number;
  currency: string;
  paidStatus: string;
  cardToken: string;
}

/**
 * The answer when the issuer wants the payer to authenticate before it will
 * authorize (HTTP 202). Nothing is charged yet and nothing was declined: the
 * charge waits on the payer.
 *
 * Show the payer the issuer's step-up page: post `accessToken` to `stepUpUrl`
 * (for example in a hidden form inside an iframe), with `returnUrl` set to the
 * `authenticationReturnUrl` you sent. When the payer comes back, finish the
 * charge with `cards.completeAuthentication`, passing `invoiceId` and
 * `authenticationTransactionId`.
 */
export interface ChargeTokenAuthenticationRequired {
  requiresAuthentication: true;
  invoiceId: number;
  cardToken: string;
  stepUpUrl: string;
  accessToken: string;
  authenticationTransactionId: string;
  message: string | null;
}

/**
 * Parameters for `cards.setupAuthentication`, the first step of a 3-D Secure
 * charge. `reference` is your own name for it in the gateway's records; the card
 * token is used when you send none.
 */
export interface SetupAuthenticationParams {
  cardToken: string;
  reference?: string;
}

/**
 * What the browser needs to collect the payer's device data: load
 * `deviceDataCollectionUrl` in the payer's browser with `accessToken`, then send
 * `referenceId` as `authenticationReferenceId` on `cards.charge`. Nothing is
 * charged by this call.
 */
export interface SetupAuthenticationResult {
  cardToken: string;
  referenceId: string;
  accessToken: string;
  deviceDataCollectionUrl: string;
}

/**
 * Parameters for `cards.completeAuthentication`, the last step of a 3-D Secure
 * charge: the `invoiceId` and `authenticationTransactionId` of the
 * {@link ChargeTokenAuthenticationRequired} answer, once the payer is back.
 */
export interface CompleteAuthenticationParams {
  cardToken: string;
  invoiceId: Numeric;
  authenticationTransactionId: string;
}

export interface RevokeTokenParams {
  cardToken: string;
}

export interface RevokeTokenResult {
  message: string;
}

/**
 * Parameters for `recurring.create`. `endDate` is an ISO date (YYYY-MM-DD) that
 * must be after today.
 */
export interface CreateRecurringParams {
  firstName: string;
  lastName: string;
  email: string;
  orderTitle: string;
  orderAmount: Numeric;
  currency: CurrencyCode;
  cadenceInterval: CadenceInterval;
  cadenceCount: Numeric;
  totalCycles?: Numeric;
  endDate?: string;
  consentText: string;
  externalReference?: string;
  redirectionUrl?: string;
  webhookUrl?: string;
}

export interface CreateRecurringResult {
  checkoutUrl: string;
  mandateId: string;
  invoiceId: number;
  expiresAt: string;
}

/** Which early payment `recurring.payEarly` asks for. */
export type PayEarlyIntent = 'next' | 'remaining';

/**
 * A checkout for an early installment payment. Send the payer to `checkoutUrl`
 * before `expiresAt`. `amount` is the sum due now in minor units of `currency`:
 * the next installment, or everything still due. `cycle` is the first cycle it
 * pays.
 */
export interface PayEarlyResult {
  checkoutUrl: string;
  mandateId: string;
  invoiceId: number;
  intent: PayEarlyIntent;
  amount: number;
  currency: string;
  cycle: number;
  expiresAt: string;
}

export interface MandateStatusResult {
  mandateId: string;
  status: string;
  amount: number;
  completedCycles: number;
  totalCycles: number | null;
  nextChargeAt: string | null;
}

export interface CancelMandateResult {
  cancelled: boolean;
  status: string;
}

export interface PauseMandateResult {
  paused: boolean;
  status: string;
}

export interface ResumeMandateResult {
  resumed: boolean;
  status: string;
}

/** Every webhook event type GetPayin can deliver. */
export const WebhookEventType = {
  InvoicePaid: 'invoice.paid',
  InvoiceNotPaid: 'invoice.not_paid',
  InvoiceVoided: 'invoice.voided',
  InvoiceRefunded: 'invoice.refunded',
  InvoiceAuthorizationReversed: 'invoice.authorization_reversed',
  InvoiceAuthorized: 'invoice.authorized',
  SubscriptionActivated: 'subscription.activated',
  SubscriptionCharged: 'subscription.charged',
  SubscriptionPaymentFailed: 'subscription.payment_failed',
  SubscriptionSuspended: 'subscription.suspended',
  SubscriptionCancelled: 'subscription.cancelled',
  SubscriptionCompleted: 'subscription.completed',
  InstallmentPlanActivated: 'installment.plan_activated',
  InstallmentCharged: 'installment.charged',
  InstallmentPaymentFailed: 'installment.payment_failed',
  InstallmentPlanSuspended: 'installment.plan_suspended',
  InstallmentPlanCompleted: 'installment.plan_completed',
  VccPaymentSuccess: 'vcc.payment_success',
  VccPaymentFailed: 'vcc.payment_failed',
  CardTokenChargeSucceeded: 'card_token.charge_succeeded',
  CardTokenChargeFailed: 'card_token.charge_failed',
  CardTokenCreated: 'card_token.created',
  CardTokenFailed: 'card_token.failed',
} as const;

export type WebhookEventName = (typeof WebhookEventType)[keyof typeof WebhookEventType];

/** The raw webhook body as delivered by GetPayin (snake_case JSON). */
export interface WebhookPayload {
  event: string;
  event_triggered_at?: string;
  timezone?: string;
  success: number;
  invoice_id?: number;
  invoice_status?: string;
  message?: string | null;
  auth_code?: string | null;
  refund_amount?: string | number;
  refund_currency?: string;
  mandate_id?: string;
  external_reference?: string;
  subscription_status?: string;
  tokenization_id?: string;
  card_token?: string;
  card_brand?: string;
  card_last4?: string;
  card_exp_month?: string;
  card_exp_year?: string;
  signature?: string;
  signature_v2?: string;
  [key: string]: unknown;
}

/**
 * A verified webhook event with camelCase fields; `raw` holds the full body.
 *
 * `signatureVersion` says which signature vouched for it. At version 2 every
 * field the signature covers is authenticated, `event` included. At version 1
 * only `success`, `invoiceId` and `invoiceStatus` are: `event` is left undefined
 * because version 1 does not cover the event name (the name the payload claims
 * is in `unverifiedEvent`), `message` is left undefined because the SDK
 * trusts more fields under version 2, which binds each value to its field (the
 * text the payload claims is in `unverifiedMessage`), and the fields after it
 * stay on `raw` only.
 *
 * `eventTriggeredAt`, `timezone`, `authCode`, `refundAmount` and `refundCurrency`
 * are delivered outside both signatures. Read them as information, not proof.
 */
export interface WebhookEvent {
  signatureVersion: 1 | 2;
  event?: WebhookEventName | string;
  unverifiedEvent?: string;
  unverifiedMessage?: string | null;
  eventTriggeredAt?: string;
  timezone?: string;
  success: boolean;
  invoiceId?: number;
  invoiceStatus?: string;
  message?: string | null;
  authCode?: string | null;
  refundAmount?: string | number;
  refundCurrency?: string;
  mandateId?: string;
  externalReference?: string;
  subscriptionStatus?: string;
  tokenizationId?: string;
  cardToken?: string;
  cardBrand?: string;
  cardLast4?: string;
  cardExpMonth?: string;
  cardExpYear?: string;
  raw: WebhookPayload;
}
