# @getpayin/getpayin

[![CI](https://github.com/GetPayin-Tech/getpayin-js/actions/workflows/ci.yml/badge.svg)](https://github.com/GetPayin-Tech/getpayin-js/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@getpayin/getpayin.svg)](https://www.npmjs.com/package/@getpayin/getpayin)
[![install size](https://packagephobia.com/badge?p=@getpayin/getpayin)](https://packagephobia.com/result?p=@getpayin/getpayin)

Official **server-side** Node.js/TypeScript SDK for the GetPayin payment
integration API. It wraps every integration endpoint with an idiomatic, typed
API and computes the order-sensitive HMAC-SHA256 signatures for you, so you
never have to build them by hand.

- Checkouts (`invoices.create`), for a payer, a saved customer, or saved products
- Payment operations (`payments.void` / `refund` / `settle` / `reverseAuthorization` / `checkStatus`)
- Server-to-server card charges (`vcc.charge`)
- Hosted card tokenization, stored-card charges and 3-D Secure (`cards.createTokenization` / `charge` / `setupAuthentication` / `completeAuthentication` / `revoke`)
- Your saved products and customers, with their sales statistics (`products.*`, `customers.*`)
- Recurring mandates (`recurring.create` / `status` / `cancel` / `pause` / `resume` / `payEarly`)
- Webhook signature verification (`webhooks.verify`)
- Return link verification for the browser redirect and the app return link (`returnLinks.verify`)

> **Server-side only.** Signing uses your secret `hashToken`. Never ship it to a
> browser or mobile client.

## Requirements

- Node.js **18+** (uses the built-in global `fetch` and `node:crypto`).
  Node 18 reached end-of-life in April 2025 — it is still supported and tested
  here, but new projects should be on 20 or 22.
- Zero runtime dependencies
- Ships ESM and CommonJS builds with per-format type declarations

## Install

```bash
npm install @getpayin/getpayin
```

## Quick start

```ts
import { GetpayinClient } from '@getpayin/getpayin';

const getpayin = new GetpayinClient({
  publicToken: process.env.GETPAYIN_PUBLIC_TOKEN!,
  hashToken: process.env.GETPAYIN_HASH_TOKEN!, // secret — server-side only
  // baseUrl defaults to https://pay.getpayin.com
  // timeoutMs defaults to 30000 (per attempt)
  // maxRetries defaults to 2 (set 0 to disable retries)
});

const checkout = await getpayin.invoices.create({
  firstName: 'John',
  lastName: 'Doe',
  email: 'john@example.com',
  orderTitle: 'Gold Plan',
  orderAmount: '250.00', // pass amounts as strings to control the exact wire form
  currency: 'USD',
  redirectionUrl: 'https://shop.example.com/return',
  webhookUrl: 'https://shop.example.com/webhooks/getpayin',
});

// Redirect the payer to the hosted checkout:
console.log(checkout.checkoutUrl, checkout.invoiceId, checkout.expiresAt);
```

Pass `iframe: true` to receive a `checkoutUrl` suitable for embedding — for
example rendering the hosted checkout inside an `<iframe>` on your own page
instead of a full-page redirect:

```ts
const embedded = await getpayin.invoices.create({
  firstName: 'John',
  lastName: 'Doe',
  email: 'john@example.com',
  orderTitle: 'Gold Plan',
  orderAmount: '250.00',
  currency: 'USD',
  iframe: true, // optional, unsigned passthrough (like paymentMode)
});
```

Then embed the returned checkout URL on your page. The `<iframe>` needs `allow="payment *"` so Apple Pay and Google Pay work inside the frame, and your page must listen for the completion message — in iframe mode the checkout signals the parent via `postMessage` instead of redirecting:

```html
<iframe
  src="CHECKOUT_URL"
  allow="payment *"
  style="width:100%;min-height:640px;border:0"
  title="Secure checkout"
></iframe>
<script>
  addEventListener('message', function (e) {
    if (e.origin !== 'https://pay.getpayin.com') return; // your API base origin
    if (!e.data || e.data.type !== 'getpayin_payment') return;
    window.location.href = e.data.success ? '/thank-you' : '/checkout?failed=1';
  });
</script>
```

> The embedding page's origin must exactly match your integration's registered **Origin**, or the browser blocks framing and the message never arrives.

Both credentials are issued in the GetPayin dashboard under
**Settings → Payment Integrations**. `publicToken` is sent on every request;
`hashToken` is the secret used only to sign — it never leaves your server.

### Matching a payment to your order

Pass your own id as `externalReference` (up to 255 characters). It comes back on
every webhook and return link for the payment, **inside their signatures**, so you
can find the order by it without keeping the invoice id. Several payments may
carry one reference; it is not a deduplication key.

Pass `returnState` (up to 128 letters, digits, `-` and `_`, and hard to guess) to
get it back unchanged as `state` on the return link. It is **not signed**, so
compare it with the value you stored: see [Return links](#return-links).

```ts
await getpayin.invoices.create({
  /* customer + order fields */
  externalReference: 'order-1057',
  returnState: crypto.randomUUID(),
});
```

### Charging a saved customer or saved products

Save a customer with [`customers.create`](#customers) and pass its `id` as
`customerId`: `firstName`, `lastName` and `email` are then optional, and the
payment is that customer's. Without a `customerId` all three are required, and the
SDK throws `GetpayinValidationError` naming the one that is missing. A blank
`customerId` counts as not sent.

Save products with [`products.create`](#products) and pass them as `items`
instead of `orderTitle`, `orderAmount` and `currency`:

```ts
const checkout = await getpayin.invoices.create({
  customerId: customer.id,
  items: [
    { productId: beans.id, quantity: 2 },
    { productId: grinder.id, quantity: 1 },
  ],
  redirectionUrl: 'https://shop.example.com/return',
});
```

`items` takes 1 to 50 entries, each a product `id` and a whole `quantity` from 1
to 10000. The amount is the sum of price times quantity in the products' minor
units, never rounded, and the checkout title is built from the product names.
Every product must be priced in one currency. `currency` is optional with
`items`; when you send it, it must be that currency. `orderTitle` and
`orderAmount` are refused with `items`. The same `items` work on `cards.charge`
(in place of `price`, `product` and `currency`) and on `vcc.charge` (in place of
`price` and `product`, with `currencyId` optional).

A property typed `T | undefined` cannot satisfy these union params, so build an
optional `customerId` or `items` with a conditional spread:

```ts
const params = {
  ...(id ? { customerId: id } : { firstName, lastName, email }),
  ...(items ? { items } : { orderTitle, orderAmount, currency }),
  redirectionUrl: 'https://shop.example.com/return',
};
```

A call that does not use `customerId` or `items` sends exactly the body and
signatures it always sent.

`invoices.create` also takes `tokenizationConsentText` (required to keep the card
when `mode` is `'fields'`: the exact wording the payer agreed to),
`installmentsEnabled` with `installments` (2 to 24) to offer installments, and
returns `externalReference`, `tokenizationId` and the `fields` block when they
apply. None of them is signed.

## Payment operations

```ts
await getpayin.payments.void({ invoiceId });
await getpayin.payments.settle({ invoiceId, amount: '50.00' });
await getpayin.payments.reverseAuthorization({ invoiceId });

const status = await getpayin.payments.checkStatus({ invoiceId });
// { invoiceId, paidStatus, authCode }

// Refunds are idempotent when you pass an idempotency key — safe to retry:
const refund = await getpayin.payments.refund(
  { invoiceId, amount: '10.50' },
  { idempotencyKey: 'refund-order-1234' },
);
// { invoiceId, paidStatus, authCode, refundAmount }
```

## Card tokenization

Cards are saved on GetPayIn's hosted page, so the card number never reaches your
server. Open a tokenization, send the payer to its address, and take the card
token from the `card_token.created` webhook:

```ts
const tokenization = await getpayin.cards.createTokenization({
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  externalReference: 'customer-42-card', // your id; makes a retry safe
  redirectionUrl: 'https://shop.example.com/cards/return',
  webhookUrl: 'https://shop.example.com/webhooks/getpayin',
});

// Send the payer here before tokenization.expiresAt:
console.log(tokenization.tokenizationUrl, tokenization.status); // 'pending'
```

On the page the card is authorized for one unit of your currency (set `currency`
to change it) to prove it is live, and the hold is released straight away: the
payer is not charged. Then:

- **The signed `card_token.created` webhook is the delivery to trust.** A run that
  cannot store the card raises `card_token.failed` instead.
- A repeated call with the same `externalReference` returns the run already
  opened, or the card it produced (`status: 'completed'`, `cardToken` set),
  rather than putting a second hold on the payer.
- The call is refused with `403` when card saving is not enabled for your
  account, and the SDK does not retry it on its own.

> **Upgrading from 0.5:** `cards.tokenize`, which sent a card number from your
> server, is removed. The endpoint it called no longer exists, so every call
> failed. Use `cards.createTokenization` as above.

Then charge the saved card, and revoke it when you are done with it:

```ts
await getpayin.cards.charge({
  cardToken: 'CRD-9a07', // from the card_token.created webhook
  initiator: 'merchant',
  currency: 'USD',
  price: '100.00',
  product: 'Monthly rebill',
});

await getpayin.cards.revoke({ cardToken: 'CRD-9a07' });
```

The `amount` in the answer to `cards.charge` (and to `cards.completeAuthentication`)
is the invoice total in hundredths of the currency's major unit, for every
currency: the `price` you send times 100, or the total of the `items` (with
`items`, `price` is refused). Both calls include any fees your account passes on
to the customer. The SDK returns it as the server sent it.

The cardholder name and the billing address are optional: left out, the charge
uses the customer stored with the card. If you send a `country`, a `US` or `CA`
address still needs its state fields (below). When the payer is present, pass
`cvv` (3 or 4 digits, sent for this one charge and never stored) and what you
know of their device: `customerIp`, `userAgent` and `deviceFingerprintId`.

For `US` and `CA` billing addresses, also pass the state fields the API
requires: `usState` + `postalCode` (US) or `canadaState` + `postalCode` (CA).
The issuer checks both against the card, so the SDK throws
`GetpayinValidationError` — naming the missing field — rather than send a
charge it cannot verify. `country` is matched without regard to case and is
upper-cased before signing, so `us` and `US` are the same country.

### 3-D Secure on a stored card

Ask for 3-D Secure when the payer is present. Four steps:

```ts
// 1. Profile the payer's device. Nothing is charged.
const setup = await getpayin.cards.setupAuthentication({ cardToken: 'CRD-9a07' });
// In the payer's browser: load setup.deviceDataCollectionUrl with setup.accessToken.

// 2. Charge, passing the reference id and where the issuer returns the payer.
const charge = await getpayin.cards.charge({
  cardToken: 'CRD-9a07',
  initiator: 'customer',
  currency: 'USD',
  price: '100.00',
  product: 'Order #4120',
  authenticationReferenceId: setup.referenceId,
  authenticationReturnUrl: 'https://shop.example.com/3ds/return',
  authenticationChallenge: 'preference', // or 'mandate'; optional
});

if (charge.requiresAuthentication) {
  // 3. Nothing was charged and nothing was declined: the issuer wants the payer.
  //    Post charge.accessToken to charge.stepUpUrl in the payer's browser.
  //    When the payer comes back to your return URL:
  const paid = await getpayin.cards.completeAuthentication({
    cardToken: 'CRD-9a07',
    invoiceId: charge.invoiceId,
    authenticationTransactionId: charge.authenticationTransactionId,
  });
  // 4. paid.paidStatus
} else {
  // The issuer did not challenge: the card was charged.
}
```

Call `setupAuthentication` first: `authenticationReferenceId` comes from it, and
`authenticationReferenceId` and `authenticationReturnUrl` go together (the SDK
throws `GetpayinValidationError` when only one is set). A charge that sends
neither never asks for 3-D Secure. Its result is typed as a plain
`ChargeTokenResult` when you pass an object literal, or a value typed
`ChargeTokenParams & ChargeWithoutAuthentication`. For a value typed
`ChargeTokenParams`, the result is a union of `ChargeTokenResult` and
`ChargeTokenAuthenticationRequired`: narrow it on `requiresAuthentication` first.

The issuer's answer is a result, not an error: a charge that waits for the payer
resolves to `ChargeTokenAuthenticationRequired` (`requiresAuthentication: true`).
A charge the issuer declines, or an authentication that fails, throws
`GetpayinApiError` with status `422` and the gateway's reason in `message`; it
carries no invoice id, and `error.raw.reason_code` has the code. `charge` is
retried only when you pass an `idempotencyKey`, which the API honors on this call;
`completeAuthentication` is never retried.

### Card data and PCI

The hosted checkout (`invoices.create`) and hosted tokenization keep card data
off your servers. Hosted card fields put your page in charge of the form, which
moves you from **PCI SAQ A to SAQ A-EP** (see below). `vcc.charge` is different:
it takes the card number, expiry and security code in the call itself, so card
data passes through your server and your PCI obligations are those of a merchant
that handles it. Confirm with your acquirer before you use it, and never log the
request.

### Keeping the card on a payment the payer is already making

When the payer is buying something, you do not need a separate run to store
their card. Pass `tokenize: true` to `invoices.create` and one checkout does
both: one authorization, the sale stands, and the card is saved from it.

```ts
const checkout = await getpayin.invoices.create({
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  orderTitle: 'Order #4120',
  orderAmount: '250.00',
  currency: 'EGP',
  tokenize: true,
});

// checkout.tokenizationId identifies the run; the card itself arrives on the
// card_token.created webhook, and you charge it later with cards.charge.
```

`tokenize` is **not part of the signature**, so an integration already live can
start sending it without touching its signing code.

The payer ticks a "save my card" consent on the checkout. It governs the card,
not the sale: leaving it unticked still completes the payment and simply keeps
no card. You hear either way — `card_token.created` carries the token, and a run
that ends without one raises `card_token.failed`. Correlate both to the order by
`invoice_id`.

Requires card saving to be enabled for your account, and the account to be
on Cybersource Unified Checkout. The call is refused with `403` otherwise; no
invoice is created when it is refused. With `mode: 'fields'` the payer ticks no
box of ours, so pass `tokenizationConsentText`, the exact wording you showed them
(the SDK throws `GetpayinValidationError` without it).

## Hosted card fields

Collect the card on your own page instead of sending the payer to the hosted
checkout. The card number and security code are rendered by CyberSource inside
iframes, so no card data reaches your DOM, your JavaScript or your servers —
but your page owns the form, which moves you from **PCI SAQ A to SAQ A-EP**.
Confirm that is acceptable to your acquirer before building.

On your server, ask for a fields session:

```ts
const checkout = await getpayin.invoices.create({
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  orderTitle: 'Order #4120',
  orderAmount: '250.00',
  currency: 'EGP',
  mode: 'fields',
});

// Safe to put in the page — it names this one payment and nothing else.
const clientToken = checkout.fields!.clientToken;
```

In the browser, from the separate `/fields` entry point:

```ts
import { loadFields } from '@getpayin/getpayin/fields';

const fields = await loadFields({
  clientToken,
  number: '#card-number',
  securityCode: '#card-cvc',
  styles: { input: { 'font-size': '16px', color: '#111' } },
});

const { amountMinor, currency } = await fields.mount();

const result = await fields.pay({ expirationMonth: '04', expirationYear: '2030' });

if (result.success) {
  window.location.href = result.returnUrl!;
}
```

`pay()` **resolves** for a decline as well as an approval — a refused card is an
answer, not an exception — so branch on `result.success`. It rejects only when
the attempt could not be completed at all.

Every rejection carries a `code`. Treat `fields_unavailable`,
`fields_unsupported`, `session_invalid` and `origin_not_allowed` as "stop and
send the payer to `checkout.checkoutUrl`"; anything else concerns that attempt
alone and can be retried on the same mounted fields.

A few things worth knowing:

- **`@getpayin/getpayin/fields` is a separate entry point on purpose.** The main
  export is server-side and holds your `hashToken`; this one runs in the payer's
  browser and must never see it. Importing one does not pull in the other.
- **The SDK script is fetched from GetPayIn, not bundled here.** It is versioned
  alongside the API it talks to, and the card iframes have to come from the
  origin your capture context was issued for. Pass `apiBase` when your page is
  not served from the same origin as GetPayIn.
- **Wallets come from a second widget beside the card fields**, not from the
  fields themselves, because they tokenize a card and nothing else. Name the wallets
  and a container and GetPayIn mounts one for them alone:

  ```ts
  const fields = await loadFields({
    clientToken,
    number: '#card-number',
    securityCode: '#card-cvc',
    wallets: ['GOOGLEPAY'],
    wallet: '#wallet-button',
  });

  fields.on('success', (result) => {
    window.location.href = result.returnUrl!;
  });
  ```

  A payer who uses the wallet never calls `pay()`, so its outcome arrives as a
  `success` or `declined` event rather than a returned promise.

  **Google Pay works on your origin as it stands. Apple Pay needs your domain
  verified first.** Apple fetches an association file from the domain showing
  the button, and that domain is yours, not GetPayIn's. Ask GetPayIn for the file,
  serve it at your own `/.well-known/apple-developer-merchantid-domain-association`,
  and `'APPLEPAY'` is accepted once they have confirmed it. Until then it is
  quietly dropped and the card fields are unaffected. `checkoutUrl` remains the
  fallback for any browser that cannot run either.

- Hosted fields need a **registered origin** on your integration and the feature
  enabled for your account.

## Products

Save the things you sell, then charge them by id with `items`. Every call is
signed with the version 2 signature, which the SDK always sends.

```ts
const beans = await getpayin.products.create({
  name: 'Coffee beans 1 kg',
  price: 12345, // an integer in hundredths of the major unit: 123.45. Never a decimal.
  currency: 'USD',
  description: 'Whole beans',
  unit: 'Box', // the name of one of your units, in any case
  images: ['https://cdn.example.com/beans.png'], // up to 8 HTTPS URLs
  externalReference: 'sku-1001', // your own id, unique among your products
});

const page = await getpayin.products.list({ page: 1, search: 'coffee' });
// page.data: Product[], page.meta: { currentPage, lastPage, perPage, total }

const one = await getpayin.products.retrieve(beans.id);
await getpayin.products.update(beans.id, { price: 11900, description: '' }); // '' clears
await getpayin.products.delete(beans.id);
```

A page holds 20 products, oldest first. `search` matches part of the name and
`externalReference` matches exactly. `update` takes any of the create fields (at
least one); a field left out keeps its value, an empty string clears
`description`, `unit` or `externalReference`, and a list of `images` replaces the
whole list (`images: []` clears it).

Statistics, with `from` and `to` as `YYYY-MM-DD` strings or `Date`s (a `Date` is
read as its UTC day), and `granularity` (`'day'`, `'week'` or `'month'`, which
needs both days, at most 366 days apart) to add a `series`:

```ts
await getpayin.products.stats({ from: '2026-05-01', to: '2026-05-31', granularity: 'week' });
// { range, products, added, series?: [{ periodStart, added }] }

await getpayin.products.retrieveStats(beans.id, { from: '2026-05-01', to: '2026-05-31' });
// { range, payRequests, quantitySold, revenue: [{ currency, amount }], firstSoldAt, lastSoldAt, series? }

await getpayin.products.top({ limit: 5 }); // limit 1 to 10
// { range, limit, products: [{ product, quantitySold, revenue }] }
```

Money is `[{ currency, amount }]` in minor units, one entry per currency, never
summed across currencies. `quantitySold` can have decimals.

Errors are typed: a product that is not yours or does not exist throws
`GetpayinNotFoundError` (404); a delete while a pay request or estimate still
uses the product throws `GetpayinConflictError` (409), and its `message` says
why; a rejected field, or an `externalReference` another product already has,
throws `GetpayinApiError` with status 422 and the field in `errors`.

## Customers

The same surface for the people who pay you.

```ts
const customer = await getpayin.customers.create({
  firstName: 'John',
  lastName: 'Doe', // names hold letters and spaces only
  email: 'john.doe@example.com', // unique among your customers, deleted ones included
  phone: '+201000000000',
  currency: 'EGP', // defaults to your account currency
  externalReference: 'crm-42',
});

await getpayin.customers.list({ search: 'john', externalReference: 'crm-42' });
await getpayin.customers.retrieve(customer.id);
await getpayin.customers.update(customer.id, { phone: '' });
await getpayin.customers.delete(customer.id); // 409 while the customer has pay requests

await getpayin.customers.stats({ from: '2026-01-01', to: '2026-12-31', granularity: 'month' });
// { range, customers, added, paying, series?: [{ periodStart, added, paying }] }

await getpayin.customers.retrieveStats(customer.id);
// { range, paymentsCount, paid, refunded, lastPaymentAt, openPayRequests, series? }

await getpayin.customers.top();
// { range, limit, customers: [{ customer, paymentsCount, paid }] }
```

Pass `customer.id` as `customerId` to `invoices.create` to start a payment for
the customer. The customer needs a first name, a last name and an email for that;
add them with `customers.update` first, or `invoices.create` is refused with a
422 under `customer_id`.

### Creating safely

`products.create` and `customers.create` take an `idempotencyKey`. The same key
with the same request returns the first record, so a retry never makes a second
one. A reused key with a different request is always refused with 422 under
`idempotency_key` (`GetpayinIdempotencyKeyError`). If you pass no key, the SDK
makes one for the call and sends the same key on every retry after a timeout or a
5xx, so these two calls are retried safely without any work from you. Update and
delete take no key and are not retried.

## Recurring mandates

```ts
const mandate = await getpayin.recurring.create(
  {
    firstName: 'Sam',
    lastName: 'Doe',
    email: 'sam@example.com',
    orderTitle: 'Gold subscription',
    orderAmount: '250.00',
    currency: 'USD',
    cadenceInterval: 'month',
    cadenceCount: 1,
    totalCycles: 12,
    consentText: 'I authorise recurring monthly charges.',
  },
  { idempotencyKey: 'sub-signup-42' },
);

await getpayin.recurring.status(mandate.mandateId);
await getpayin.recurring.pause(mandate.mandateId);
await getpayin.recurring.resume(mandate.mandateId);
await getpayin.recurring.cancel(mandate.mandateId);
```

For an installment plan, let the payer pay early:

```ts
const early = await getpayin.recurring.payEarly(mandate.mandateId, 'next'); // or 'remaining'
// Send the payer to early.checkoutUrl. early.amount is in minor units of early.currency.
```

`'next'` pays the next installment now and `'remaining'` pays everything still
due. It is refused with `403` when installments are not enabled for your
account, and with `422` when the plan cannot be paid early at this moment. The
call carries no key and is not retried.

## Idempotency

Retrying a write after a network error or timeout risks performing it twice. To
make that safe, pass an `idempotencyKey` in the per-call overrides: the SDK sends
it as the `Idempotency-Key` header. Keys are scoped per integration and capped at
64 characters of printable ASCII, with no space at either end; the SDK refuses any
other key with `GetpayinValidationError` before anything is sent. A blank key
counts as no key.

What a reused key does depends on the call:

| Call                                                       | Same key, same request               | Same key, different request                                                                                                                        |
| ---------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoices.create`, `vcc.charge`, `cards.charge` (payments) | the first payment, not charged again | **depends on the integration:** a newer integration refuses it with `422` under `idempotency_key`; an older one gets the first payment back anyway |
| `payments.refund`, `recurring.create`                      | the first result                     | refused with `409`                                                                                                                                 |
| `products.create`, `customers.create`                      | the first record                     | always refused with `422` under `idempotency_key`; the SDK makes a key when you pass none                                                          |

Because an older integration quietly returns the first payment for a reused key,
**send a new key for every new payment** whichever kind of integration you have.
Only these calls honor the header.

```ts
await getpayin.vcc.charge({/* card + order fields */}, { idempotencyKey: 'vcc-order-1234' });
await getpayin.cards.charge({/* token + order fields */}, { idempotencyKey: 'tok-order-1234' });
await getpayin.invoices.create({/* customer + order fields */}, { idempotencyKey: 'order-1234' });
```

The refusals are typed, and every one is still a `GetpayinApiError`:

```ts
import { GetpayinConflictError, GetpayinIdempotencyKeyError } from '@getpayin/getpayin';

try {
  await getpayin.invoices.create(order, { idempotencyKey });
} catch (error) {
  if (error instanceof GetpayinIdempotencyKeyError) {
    // the key was used for a different request (422): use a new key.
    // error.message is the server's sentence.
  }
}
```

A `cards.charge` or `vcc.charge` that is sent again after a timeout can be
answered `422` with "This charge was already submitted with the same idempotency
key." and no field errors. A `vcc.charge` sent with no key gets it too when it
repeats the same card, amount, currency and purpose shortly after an earlier
one. The SDK throws it as
`GetpayinChargeAlreadySubmittedError`. It is not a decline: the first attempt was
recorded and may still be running or waiting for the payer. Treat the outcome as
unknown, and check the payment against your own records or wait for its webhook
before you charge again. The SDK never retries it, and a new charge needs a new
key.

A `vcc.charge` answered `422` with `unconfirmed: true` (`charge_unconfirmed`) is
thrown as `GetpayinChargeUnconfirmedError`. It means the bank never answered, or
an earlier attempt for the same card and amount is still unanswered, so the card
may already be charged. It is not a decline: treat the outcome as unknown and
check your records or the webhook before you charge again. The SDK never retries
it.

`GetpayinChargeUnconfirmedError` and `GetpayinChargeAlreadySubmittedError` both
extend `GetpayinOutcomeUnknownError`, so one `catch` handles the unknown outcomes
the SDK can recognize. The SDK never retries any of them.

It does not cover every unknown outcome. A timeout or a cut-off body on a write
that was not retried (no key, retries used up, or `payments.settle`,
`payments.void` and `payments.reverseAuthorization`) is a `GetpayinConnectionError`,
and a 5xx such as 502 or 504 on such a write is a plain `GetpayinApiError`. The
request may have been applied in both cases. After either one on a write, check
`payments.checkStatus` or wait for the webhook before you send it again, unless
you resend a keyed call with the same key.

On a charge or a payment action, a `2xx` answer the SDK cannot take as the
result is an unknown outcome, handled by the call that got it, and always carries
the real status. That covers a body that is not a JSON object holding a `data`
object (not JSON, `{}`, `{"success":true}`, `data: null`, or a list), a body with
`success: false`, a `data` object missing a field the server always sends, a `202`
on `vcc.charge` and `cards.completeAuthentication`, and a `202` on `cards.charge`
that is not the authentication step (it does not say `requires_authentication`
with its details in a `data` object):

- `cards.charge`, `cards.completeAuthentication` and `vcc.charge` throw
  `GetpayinChargeUnconfirmedError`. The card may already be charged, so check your
  records or the webhook before you charge again.
- `payments.settle`, `payments.void`, `payments.reverseAuthorization` and
  `payments.refund` throw `GetpayinOutcomeUnknownError`: call `payments.checkStatus`
  before you send the request again.
- `payments.checkStatus` and the get calls throw a plain `GetpayinApiError` for a
  body that is not a JSON object holding a `data` object. The list calls throw it
  for a body that is not a JSON object holding a `data` list and a `meta` object.
  None of them checks which fields the records hold.

The fields checked are `invoice_id`, `invoice_number`, `amount`, `currency`,
`paid_status` and `card_token` for `cards.charge` (201) and
`cards.completeAuthentication`; the same without `card_token` for `vcc.charge`;
and `invoice_id` and `paid_status` for the payment actions. A field that is absent
or `null` counts as missing. `auth_code` and `refund_amount` stay optional. A
`success: false` answer with a non-2xx status, such as a `422` decline, is still a
plain `GetpayinApiError`.

A genuine `202` `requires_authentication` answer to `cards.charge` is still
returned as a result.

A response body that is cut off, at any status, or that does not arrive within
`timeoutMs` is a `GetpayinConnectionError`, so a call with an `idempotencyKey`
retries with the same key. When the headers had already arrived, the error carries
that HTTP status in `status` and in its message (for example "answered 201 but the
body was cut off"). On a write that status may be a success: the request may have
been applied, so check before you send it again. With no response at all, `status`
is `undefined`.

## Verifying webhooks

Pass the **raw request body** (or the parsed JSON) to `verify`. Every delivery
carries two signatures, and `verify` checks the stronger one:

- `signature_v2` signs every field by name, **together with the event name**, and
  names the kind of message it is for. It is checked whenever it is present, and a
  mismatch is never retried against the older signature.
- `signature` (version 1) does not cover the event name. Version 2 binds each
  value to its field and to the event, so the SDK trusts more fields under it.
  Version 1 is checked only when `signature_v2` is absent and you pass
  `requireSignatureV2: false`, and only against the exact shape the server sends.

```ts
import express from 'express';
import { GetpayinClient, GetpayinSignatureError } from '@getpayin/getpayin';

const getpayin = new GetpayinClient({ publicToken, hashToken });
const app = express();

app.post('/webhooks/getpayin', express.json(), (req, res) => {
  try {
    const event = getpayin.webhooks.verify(req.body);
    // event.event, event.invoiceId, event.success, event.externalReference, ...
    res.sendStatus(200);
  } catch (error) {
    if (error instanceof GetpayinSignatureError) {
      return res.sendStatus(400);
    }
    throw error;
  }
});
```

A payload without `signature_v2` is refused by default. Pass
`requireSignatureV2: false` to accept a version 1 signature instead; version 1
cannot authenticate the event name.

`hashToken` can be passed as an option to use a different token for one call.
It must be a non-empty string, or `verify` and `isValid` throw
`GetpayinValidationError`. A body that is not a JSON object (for example `null`,
a number or a list) makes `verify` throw `GetpayinSignatureError`, and `isValid`
return `false`.

What you can trust on the result:

- `event.signatureVersion` is `2` or `1`. At **version 2**, every field the
  signature covers is verified, `event` included.
- At **version 1**, only `success`, `invoiceId` and `invoiceStatus` are verified.
  `event` and `message` are left `undefined`; the name and text the payload claims
  are on `unverifiedEvent` and `unverifiedMessage`. Everything else stays on `raw`
  and is not authenticated.
- `eventTriggeredAt`, `timezone`, `authCode`, `refundAmount` and `refundCurrency`
  are delivered **outside both signatures**. Use them as information, not proof.
  For a refund, confirm the amount against your own refund record or the GetPayin
  dashboard; `payments.checkStatus` returns no amount.

> GetPayin webhook signatures carry no timestamp. Keep your own record of the
> deliveries you have handled, keyed on `invoice_id` and `event`. Two partial refunds of one invoice arrive as two `invoice.refunded`
> deliveries, so do not drop the second one as a repeat.

## Return links

After paying, the payer is sent back to your `redirectionUrl` (or, for a mobile
app integration, to your app's return link) with the outcome on the address.
`returnLinks.verify` checks it the same way, and takes the link itself, its query
string, a `URL`, or the parameters as an object.

The `redirectionUrl` you register for a payment must not contain a `#fragment`.
The result parameters are added to it as a query string, and browsers never send a
fragment to a server.

A string you pass to `verify` must start with `scheme://` or `/`, or be a bare
query (one leading `?` is allowed, so `location.search` works as it is). `verify`
refuses a string with a `#`, and a string with a `?` in its query, because the
server percent-encodes both. For a URL or path the query starts at the first `?`,
so a second `?` is refused. For a bare query only one leading `?` is allowed, so
a bare query with any other `?` is refused, with or without a leading one. If your return scheme has a query of its own, it must
percent-encode `?` and `#`.

On a server, pass the parsed object your framework already gives you, such as
Express's `req.query`, the `searchParams` of a Next.js request, or a
`URLSearchParams` built from the incoming URL, and act only on the values of the
result (`link.success`, `link.invoiceId`, and so on), never on the request
parameters. That way the values you use are the values that were verified. Do not
check the raw string and then read `req.query`: Express's `qs` parser stops at
`parameterLimit` (1000 by default), so the parsed object can lack or differ from
what the string holds. A repeated name or a bracketed name (`a[]=1`, `a[b]=1`)
becomes an array or an object there, and `verify` refuses an array or an object
for a parameter it reads. `URLSearchParams` and `qs` both decode `+` as a space.

```ts
const link = getpayin.returnLinks.verify(req.query, {
  context: 'redirect', // 'app_return' for a mobile app's return link
  expectedState: sessionStore.returnState, // the returnState you sent
  // requireSignatureV2: false, // only if your integration does not send signature_v2
});

link.success; // boolean
link.invoiceId;
link.externalReference; // signed, when you sent one
```

Before you act on a link, compare `link.invoiceId` with the invoice you created
for this order. `state` (checked for you with `expectedState`) is your own check
of the link.

`success`, `invoice_id`, `invoice_status`, `message` and `external_reference` are
signed, and verified under `signature_v2`. Under version 1 only `success`,
`invoiceId` and `invoiceStatus` are: `message` is left `undefined` and the text
the link claims is on `unverifiedMessage`. `state` is added after the
signatures and is **not** verified: `expectedState` makes the check on it for
you. `unverifiedAuthCode` and `unverifiedCardToken` hold the `auth_code` and
`card_token` the link carries, and are not verified either. Other fields on the
link are not verified, so do not act on them.
As with webhooks, a link that carries `signature_v2`
must verify under it. Unlike `webhooks.verify`, a return link that carries none is
refused by default, because version 2 is the stronger check; pass `requireSignatureV2: false` to accept a version 1 link.

If you do not want the `state` check, leave `expectedState` out. A key that is
present with an `undefined` or empty value is refused, because it usually means
the state you stored was lost and skipping the check would accept any `state`.

A payer controls their own browser, so treat the webhook as the record of the
payment and the return link as what to show them.

## Error handling

Every failure is a subclass of `GetpayinError`:

| Error                                 | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GetpayinConfigError`                 | Invalid client configuration (missing tokens, no `fetch`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GetpayinApiError`                    | The API returned an error. Carries `status`, `errors`, `raw`, `retryAfterMs`, `isNotFound` (404), `isIdempotencyConflict` (409), `isIdempotencyKeyRejected` (422 under `idempotency_key`), `isRateLimited` (429), and `isForbidden` (403, e.g. card saving or recurring payments not enabled for the account). `message` is the server's own explanation.                                                                                                                                                                                                                                                                                                                      |
| `GetpayinNotFoundError`               | A `GetpayinApiError` for 404.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GetpayinConflictError`               | A `GetpayinApiError` for 409: a refund or recurring request reused with different terms, or a delete of something still in use.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GetpayinIdempotencyKeyError`         | A `GetpayinApiError` for 422 under `idempotency_key`: the key was used for a different request. Send a new key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GetpayinOutcomeUnknownError`         | A `GetpayinApiError` for a write whose outcome is unknown: `payments.settle`, `payments.void`, `payments.reverseAuthorization` or `payments.refund` got a 2xx answer that is not a JSON object holding a `data` object, that has `success: false`, or whose `data` lacks a field the server always sends. Carries the real status. Check the invoice with `payments.checkStatus` before sending it again. The parent of the next two errors. Never retried.                                                                                                                                                                                                                    |
| `GetpayinChargeAlreadySubmittedError` | A `GetpayinOutcomeUnknownError` for the 422 "This charge was already submitted with the same idempotency key.": the first attempt was recorded and its outcome is unknown. Check your records or the webhook before charging again.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GetpayinChargeUnconfirmedError`      | A `GetpayinOutcomeUnknownError` for a `vcc.charge` 422 with `unconfirmed: true` (`charge_unconfirmed`): the bank did not answer, or an earlier attempt for the same card and amount is still unanswered, so the card may already be charged. It is not a decline. Also thrown, with the real status, when `cards.charge`, `cards.completeAuthentication` or `vcc.charge` gets a 2xx answer that is not a JSON object holding a `data` object, that has `success: false`, or whose `data` lacks a field the server always sends, or gets any 202 but the `cards.charge` authentication step. Check your records or the webhook before charging again. The SDK never retries it. |
| `GetpayinValidationError`             | Thrown before sending when the parameters cannot make a valid call (a US or CA address without its state, an idempotency key over 64 characters or not printable ASCII, a missing payer field, bad `items`). Carries `field`.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GetpayinSignatureError`              | A webhook signature did not verify.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GetpayinConnectionError`             | Network failure, timeout, or a response body that was cut off or stalled. Carries the HTTP `status` when the headers had arrived, `undefined` when no response did. Separate from the unknown-outcome errors. On a write the request may have been applied: check `payments.checkStatus` or wait for the webhook before sending again, unless it is a keyed call you resend with the same key.                                                                                                                                                                                                                                                                                 |

```ts
import { GetpayinApiError } from '@getpayin/getpayin';

try {
  await getpayin.payments.refund({ invoiceId, amount: '10.00' });
} catch (error) {
  if (error instanceof GetpayinApiError && error.isIdempotencyConflict) {
    // 409: this refund key was already used with a different amount
  }
}
```

## Retries and rate limiting

Every integration endpoint is rate limited server-side, so 429s are an expected
condition under burst traffic rather than an edge case. The SDK retries
transient failures — **429, 5xx, network errors, and timeouts** — with
exponential backoff and full jitter, honoring the server's `Retry-After` header
when present.

**A request is only ever replayed when replaying it cannot double-charge:**

| Replayed                                                                                                                  | Not replayed                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| All `GET`s (`recurring.status`, every product and customer read)                                                          | `vcc.charge`, `cards.charge`, `invoices.create` without a key                                           |
| `payments.checkStatus` (a pure read, no key needed)                                                                       | `recurring.create`, `payments.refund` without a key                                                     |
| `invoices.create`, `vcc.charge`, `cards.charge`, `payments.refund`, `recurring.create`, when you pass an `idempotencyKey` | `payments.settle`, `payments.void`, `payments.reverseAuthorization`, with or without a key              |
| `products.create`, `customers.create` (the SDK makes a key)                                                               | `cards.createTokenization`, `cards.setupAuthentication`, `cards.completeAuthentication`, `cards.revoke` |
|                                                                                                                           | `recurring.cancel` / `pause` / `resume` / `payEarly`                                                    |
|                                                                                                                           | `products` and `customers` `update` and `delete`                                                        |

A key makes a retry safe only where the API honors it: it then returns the first
result for the same request. For a payment, the retry sends the same request, so
it is never a different request under the same key. The API does not read a key
on `settle`, `void` and `reverseAuthorization`, so those take none and are never
retried. If the answer to a settle is lost, call `payments.checkStatus` before you
capture again.

So to make a refund safely retryable, pass an idempotency key — otherwise a
failed refund surfaces immediately and is yours to handle:

```ts
await getpayin.payments.refund(
  { invoiceId, amount: '10.50' },
  { idempotencyKey: 'refund-order-1234' }, // now retried on 429/5xx
);
```

Tune or disable retries per client:

```ts
new GetpayinClient({ publicToken, hashToken, maxRetries: 0 }); // off
```

`timeoutMs` applies to **each attempt**, so worst-case wall time is roughly
`(maxRetries + 1) × timeoutMs` plus backoff. For requests the SDK will not
replay, `GetpayinApiError.retryAfterMs` exposes the server's backoff hint so you
can schedule your own retry:

```ts
catch (error) {
  if (error instanceof GetpayinApiError && error.isRateLimited) {
    await enqueueAfter(error.retryAfterMs ?? 1000);
  }
}
```

## Amounts and precision

Signatures are computed over the exact bytes sent on the wire. To avoid any
floating-point ambiguity, **pass monetary amounts as strings** (e.g. `'10.50'`).
Numbers are accepted and stringified, but strings give you full control.

Money in this SDK comes in two forms.

Major units: the `price` you send on a charge, the `orderAmount` you send on an
invoice, and the `amount` you send on `payments.settle` and `payments.refund`.

Hundredths of the major unit, as integers: the `amount` in a charge answer
(`cards.charge`, `cards.completeAuthentication` and `vcc.charge`) is the invoice
total in hundredths of the currency's major unit, for every currency: the `price`
you send times 100, or the total of the `items`. `cards.charge` and
`cards.completeAuthentication` include any fees your account passes on to the
customer; `vcc.charge` adds none. The SDK returns it as the server sent it. A
product `price`, and so the prices that `items` add up, is also an **integer in
hundredths of the major unit** (`12345` is 123.45) and the SDK refuses anything
else. Money in statistics and in `recurring.payEarly` is in minor units.

## API reference

The full HTTP API — endpoints, fields, error codes, and test cards — is
documented in the GetPayin API reference:
<https://pay.getpayin.com/docs/payment_integration/index.html>

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) — in particular the note on signed-field
ordering, which is the one thing that must stay in lockstep with the server.

Security issues: see [SECURITY.md](SECURITY.md). Please do not open a public
issue for a vulnerability.

## License

MIT
