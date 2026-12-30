# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] - 2026-12-25

### Breaking

- `VerifiedReturnLink.cardToken` and `VerifiedReturnLink.authCode` are renamed `unverifiedCardToken` and `unverifiedAuthCode`. Read the new names.
- `webhooks.verify` and `webhooks.isValid` now require `signature_v2` by default. A payload without it is refused. Pass `requireSignatureV2: false` to accept a version 1 signature, and remove `requireSignatureV2: true` if you pass it, because it is now the default.
- An empty or non-string `hashToken` override on `webhooks.verify`, `webhooks.isValid`, `returnLinks.verify` and `returnLinks.isValid` now throws `GetpayinValidationError`. A webhook body that is not a JSON object (for example `null`, a number or a list) now makes `verify` throw `GetpayinSignatureError` and `isValid` return `false`.
- `cards.tokenize` is removed, with `TokenizeCardParams` and `TokenizeCardResult`. It posted a card number to `tokens/card`, an endpoint that no longer exists, so every call failed. Use `cards.createTokenization`, which opens a hosted tokenization: the payer enters the card on the hosted page, so no card data reaches your server.
- `WebhookEvent.event` is `undefined` when only the version 1 signature vouched for the payload, because version 1 does not cover the event name. The name the payload claims is on `unverifiedEvent`. At version 1 only `success`, `invoiceId` and `invoiceStatus` are exposed as verified: `message` is `undefined` on `WebhookEvent` and `VerifiedReturnLink` and the text the payload claims is on `unverifiedMessage`; the rest stay on `raw`. `VerifiedReturnLink.message` is now optional for the same reason. Read `signatureVersion` to tell the two apart, and pass `requireSignatureV2: true` to refuse version 1 altogether.
- A charge the issuer holds for the payer to authenticate (HTTP 202) used to be thrown as a `GetpayinApiError`. `cards.charge` now returns it as `ChargeTokenAuthenticationRequired`, and `ChargeTokenResult` has a new `requiresAuthentication: false` so the two can be told apart. A call whose argument is an object literal with no 3-D Secure fields, or a value typed `ChargeTokenParams & ChargeWithoutAuthentication`, is still typed as `ChargeTokenResult`. A value typed plain `ChargeTokenParams` resolves to `ChargeTokenResult | ChargeTokenAuthenticationRequired`: narrow it on `requiresAuthentication` before you read `invoiceNumber`. Code that builds a `ChargeTokenResult` by hand needs the new field.
- `CreateInvoiceParams`, `ChargeTokenParams` and `VccChargeParams` are now union types, so that `customerId` and `items` change which fields are required. They are no longer interfaces: a type that `extends` one must use an intersection instead.
- `ChargeTokenParams` no longer extends `BillingAddress`: `firstName`, `lastName`, `country`, `address` and `city` are optional, as they are on the server.
- On a money call (`cards.charge`, `cards.completeAuthentication`, `vcc.charge`, `payments.settle`, `payments.void`, `payments.reverseAuthorization`, `payments.refund`), a 2xx answer with `success: false` now throws `GetpayinChargeUnconfirmedError` or `GetpayinOutcomeUnknownError` instead of `GetpayinApiError`, so `err.name` changes (`instanceof GetpayinApiError` still holds). An answer missing a required field, and a 202 on `vcc.charge` or `cards.completeAuthentication`, used to resolve and now throw.
- The new error classes change `err.name`: a 404, a 409 and a 422 under `idempotency_key` now carry `GetpayinNotFoundError`, `GetpayinConflictError` and `GetpayinIdempotencyKeyError` instead of `GetpayinApiError`. Code that compares `err.name` must change; `instanceof GetpayinApiError` still holds.
- A 422 with the message "This charge was already submitted with the same idempotency key." and no field errors now carries `err.name` `GetpayinChargeAlreadySubmittedError` instead of `GetpayinApiError`. Code that compares `err.name` must change; `instanceof GetpayinApiError` still holds.
- An idempotency key with a space at either end, a tab or other control character, or a non-ASCII character is now refused with `GetpayinValidationError` before anything is sent. Version 0.5.0 sent any non-empty key.
- The message of a 422 about the idempotency key is now the field error the server gives for `idempotency_key`, not the general message.
- The overrides of `payments.settle`, `payments.void` and `payments.reverseAuthorization` no longer take an `idempotencyKey`: the API ignores it on those calls. Only `signal` remains.
- `invoices.create`, `cards.charge` and `vcc.charge` now throw `GetpayinValidationError` before sending when a field the server requires is missing (the payer fields without `customerId`, the order or price fields without `items`) or one it refuses is present with `items`. They used to send the call and fail with a 422.

### Fixed

- `customers`, `products` and `recurring` calls now throw `GetpayinValidationError` before sending when the id is `.` or `..`.
- `payments.settle`, `payments.void` and `payments.reverseAuthorization` are never retried. The API does not read an `Idempotency-Key` on them, so a replay after a lost answer could act twice. A key counts as retry-safe only on `invoices.create`, `vcc.charge`, `cards.charge`, `payments.refund`, `recurring.create`, `products.create` and `customers.create`, the calls that honor it. If the answer to a settle is lost, call `payments.checkStatus` before you capture again.
- Webhook verification now checks `signature_v2` whenever a delivery carries it. It signs each field by name together with the event name, so the event name is now authenticated and a changed `event` is refused. A payload with `signature_v2` that does not verify is never retried against the version 1 signature.
- The version 1 webhook check now holds `success`, `invoice_id`, `invoice_status` and `message` to the shapes the server really sends.
- A webhook for an invoice created with an `externalReference` signs `external_reference` after `message` on version 1 even when it carries no subscription or card block. Verification of such a webhook used to fail.
- Text values are trimmed before they are signed and sent, the way the server trims them (white space and invisible characters such as a no-break space, zero-width space, byte order mark and the left-to-right and right-to-left marks), except `returnState`. A value with such a character at either end used to fail verification.
- The documentation said that keeping a card with hosted card fields (`tokenize: true` with `mode: 'fields'`) is refused with 422. It is allowed when you pass `tokenizationConsentText`, and the SDK now says so and checks for it.
- A 2xx answer that is not a JSON object holding a `data` object (not JSON, `{}`, `{"success":true}`, `data: null` or a list) is now handled by the calls that read it as a result (the charge calls, `payments.settle`, `payments.void`, `payments.reverseAuthorization`, `payments.refund`, `payments.checkStatus` and the get calls), and always carries the real status. The list calls instead need a `data` list and a `meta` object, and refuse an answer without both. Other writes, such as `invoices.create`, the `recurring` writes, `cards.createTokenization`, `cards.setupAuthentication`, `cards.revoke` and the `products` and `customers` writes, still return the body as it came. `cards.charge`, `cards.completeAuthentication` and `vcc.charge` throw `GetpayinChargeUnconfirmedError`, where `cards.charge` used to throw a `GetpayinApiError` with a made-up status 202. `payments.settle`, `payments.void`, `payments.reverseAuthorization` and `payments.refund` throw `GetpayinOutcomeUnknownError`, where `payments.refund` used to return a result with undefined fields. `payments.checkStatus`, the list calls and the get calls throw a plain `GetpayinApiError`. A `202` on `cards.charge` that is not the authentication step throws `GetpayinChargeUnconfirmedError` with status 202. A genuine 202 `requires_authentication` is still returned as a result.
- A 2xx answer with `success: false` on `cards.charge`, `cards.completeAuthentication`, `vcc.charge`, `payments.settle`, `payments.void`, `payments.reverseAuthorization` or `payments.refund` now throws that call's unknown-outcome error (`GetpayinChargeUnconfirmedError` or `GetpayinOutcomeUnknownError`) with the real status, not a plain `GetpayinApiError` that reads like a decline. A non-2xx answer is unchanged: a 422 decline is still a plain `GetpayinApiError`, and the 202 `requires_authentication` answer to `cards.charge` is still a result.
- On those calls, a `data` object missing a field the server always sends now throws the same unknown-outcome error with the real status, where it used to resolve a result with `undefined` fields. The fields are `invoice_id`, `invoice_number`, `amount`, `currency`, `paid_status` and `card_token` for `cards.charge` and `cards.completeAuthentication`, the same without `card_token` for `vcc.charge`, and `invoice_id` and `paid_status` for the payment actions. A field that is absent or `null` counts as missing; `auth_code` and `refund_amount` stay optional.
- A 202 on `vcc.charge` or `cards.completeAuthentication` now throws `GetpayinChargeUnconfirmedError` with status 202. The server never answers 202 there, and it used to resolve as a success.
- A 202 `requires_authentication` answer on `cards.charge` whose `data` lacks any of `invoice_id`, `card_token`, `step_up_url`, `access_token` and `authentication_transaction_id`, or holds one as anything but a string or a number (`null`, a boolean, an object or a list), now throws `GetpayinChargeUnconfirmedError` with status 202 and the message "asking for authentication without a valid authentication step", instead of resolving as a result. The server always sends all five.
- `cards.charge` takes the authentication step only from a 202 whose `success` is `false` and `status` is `requires_authentication`, with its five details. Any other answer carrying `status: requires_authentication` (a 200 or 201, or a 202 with `success` true or missing) now throws `GetpayinChargeUnconfirmedError` with the real status. A 201 paid-looking answer carrying that status used to resolve as a step without its details.
- `vcc.charge` and `cards.completeAuthentication` now require `success: true` on a 2xx answer. A 200 whose `success` is missing, `null`, `"1"` or any other value throws `GetpayinChargeUnconfirmedError` with the real status, where it used to resolve. The server always sends `success: true` there.
- A body cut off after the response headers arrived now throws a `GetpayinConnectionError` that carries the received HTTP status and names it in the message ("answered 201 but the body was cut off"). A connection error with no response keeps `status` undefined. Retry behavior is unchanged.
- The timeout now covers reading the response body, not only the wait for the headers. A body that is cut off, at any status, or that stalls past `timeoutMs` throws `GetpayinConnectionError`, so a call with an `Idempotency-Key` retries with the same key.
- The documentation and the types now say that the `amount` in a charge answer (`cards.charge`, `cards.completeAuthentication` and `vcc.charge`) is the invoice total in hundredths of the currency's major unit, for every currency: the `price` you send times 100, or the total of the `items`. `cards.charge` and `cards.completeAuthentication` include any fees your account passes on to the customer; `vcc.charge` adds none. Product prices and the prices `items` add up are in hundredths of the major unit too. The SDK returns it unchanged and sends the same values as before.
- `returnLinks.verify` accepts a bare query with one leading `?` and nothing before it, the form `location.search` gives.
- A blank idempotency key is no longer treated as a key: it is not sent and does not make a request retryable.
- The `RequestOverrides` and README text on idempotency now describes what the server does: a payment with a reused key returns the first payment or is refused with 422 depending on the integration, a refund or recurring request is refused with 409.

### Added

- An optional `status` property on `GetpayinConnectionError`: the HTTP status the server sent when the headers arrived and the request then failed (a cut-off body, a stall past `timeoutMs`, or an abort by the caller). It is undefined when no response arrived.
- `GetpayinOutcomeUnknownError`, a `GetpayinApiError` for a write whose outcome the SDK cannot tell: the request may have been applied. `GetpayinChargeUnconfirmedError` and `GetpayinChargeAlreadySubmittedError` now extend it, so one `catch` handles every case they cover. It does not cover a timeout or a cut-off body on a write that was not retried (no key, retries used up, or settle, void and reverse), which is a `GetpayinConnectionError`, or a 5xx on such a write, which is a plain `GetpayinApiError`: the request may have been applied in both cases, so check `payments.checkStatus` or wait for the webhook before you send it again, unless you resend a keyed call with the same key. `payments.settle`, `payments.void`, `payments.reverseAuthorization` and `payments.refund` throw it, with the real status, for a 2xx answer that is not a JSON object holding a `data` object, that has `success: false`, or whose `data` lacks a field the server always sends. Check the invoice with `payments.checkStatus` or wait for the webhook before you send the request again. Nothing in this family is ever retried. `GetpayinConnectionError` stays separate.
- `GetpayinChargeAlreadySubmittedError`, a `GetpayinApiError` for the 422 "This charge was already submitted with the same idempotency key." that a `cards.charge` or `vcc.charge` gets when it is sent again after a timeout, and that a `vcc.charge` with no key gets when it repeats the same card, amount, currency and purpose shortly after an earlier one. It is not a decline: the first attempt was recorded and its outcome is unknown, so check your records or the webhook before you charge again. It is never retried.
- `GetpayinChargeUnconfirmedError`, a `GetpayinApiError` for the 422 a `vcc.charge` gets with `unconfirmed: true` (`charge_unconfirmed`): the bank never answered, or an earlier attempt for the same card and amount is still unanswered, so the card may already be charged. It is not a decline, so check your records or the webhook before you charge again. It is never retried.
- `signature_v2` on every signed request, next to the version 1 `signature`, bound to the endpoint it is for. An integration that requires version 2 now works with the SDK.
- Version 2 webhook checks: a webhook is refused when it carries a field outside the server's unsigned list, when a field name is not lowercase letters, digits and underscores, or when `event`, `success`, `invoice_id`, `invoice_status` or `message` is missing. A field named `__proto__` is kept and checked instead of being dropped.
- `returnLinks.verify` and `returnLinks.isValid` for the browser redirect and the mobile app return link: both signatures, `external_reference` verified, `state` returned unsigned for your own check, other fields on the link not verified, and an optional `expectedState` check. A link without `signature_v2` is refused by default, because version 2 is the stronger check; pass `requireSignatureV2: false` to accept a version 1 link. A link is refused when `success`, `invoice_id` or `invoice_status` is missing, when an object link carries a `state`, or any other parameter the verifier reads, that is not a string or a number, and when the `expectedState` key is present but its value is `undefined` or empty; leave the key out to skip the check. A parameter named `__proto__` is kept and checked instead of being dropped. A link passed as a string is also refused when it contains a raw `#`, when it contains a raw `?` inside the query, or when a URL or path has a second `?` (one leading `?` on a bare query is allowed); a link passed as a parsed object is refused when a value is not a string or a number. A genuine redirect has none of these.
- `cards.createTokenization` for hosted tokenization, with `CreateTokenizationParams` and `CreateTokenizationResult`. The currency is sent upper-cased.
- `externalReference` and `returnState` on `invoices.create`. Neither is part of the signature.
- `refundAmount`, `refundCurrency` and `signatureVersion` on `WebhookEvent`, and `signature_v2`, `refund_amount` and `refund_currency` on `WebhookPayload`. The refund fields and `authCode` are delivered outside the signatures; read them as information.
- `requireSignatureV2` on `webhooks.verify` and `returnLinks.verify`.
- `GetpayinNotFoundError` (404), `GetpayinConflictError` (409) and `GetpayinIdempotencyKeyError` (422 under `idempotency_key`), all still `GetpayinApiError`, with the server's message. `isNotFound` and `isIdempotencyKeyRejected` on `GetpayinApiError`.
- An idempotency key longer than 64 characters, or one that is not printable ASCII (a control character, a non-ASCII character, or a space at either end), is refused with `GetpayinValidationError` before anything is sent.
- `products` and `customers`: `list`, `create`, `retrieve`, `update`, `delete`, and the statistics calls `stats`, `retrieveStats` and `top`, with typed requests and responses (including the list `meta`, money per currency in minor units and the series). They are signed with version 2 only. GET and DELETE carry the token and signature in the query string, percent-encoded; POST and PATCH carry them in the JSON body. `price` is an integer in hundredths of the major unit, `images` sign one line per URL by position and an empty list signs as an empty line. 404 throws `GetpayinNotFoundError`, a delete of a record in use throws `GetpayinConflictError`, and a rejected field is a 422 `GetpayinApiError`. A blank id is refused before anything is sent.
- `products.create` and `customers.create` accept an `idempotencyKey`. When you pass none, the SDK makes one for the call and sends the same key on every retry after a timeout or a 5xx, so a create is retried without making a second record. A reused key with a different request throws `GetpayinIdempotencyKeyError`.
- `customerId` on `invoices.create`: `firstName`, `lastName` and `email` become optional, and stay required without it. A blank value is not sent and not signed. In version 1 it signs last, after `orderDetails`.
- `items` (1 to 50 saved products, each with a whole `quantity` from 1 to 10000) on `invoices.create`, `cards.charge` and `vcc.charge`. They replace `orderTitle`, `orderAmount` and `currency` (or `price`, `product` and `currency`, or `price` and `product`), and sign after every other field in both signature versions, one product id and one quantity per entry.
- `installmentsEnabled`, `installments` and `tokenizationConsentText` on `invoices.create` (unsigned), checked against the server's rules, and `externalReference` on the result.
- `cards.charge` signs and sends `cvv`, `customerIp`, `userAgent`, `deviceFingerprintId`, `authenticationReturnUrl`, `authenticationChallenge` and `authenticationReferenceId`, in the server's order.
- `cards.setupAuthentication` and `cards.completeAuthentication`, the first and last steps of a 3-D Secure charge, and `ChargeTokenAuthenticationRequired`, the typed result of a charge that waits for the payer (HTTP 202), which is returned and no longer thrown.
- `recurring.payEarly(mandateId, intent)` opens a checkout for the next installment or for everything still due. Only the mandate id is signed.

## [0.5.0] - 2026-11-18

### Fixed

- `webhooks.verify()` now accepts `card_token.created` and `card_token.failed`. Both carry the tokenisation and the card it produced, and GetPayIn signs all of those fields; this SDK signed none of them, so every card-token webhook failed verification. Both events are on by default for every integration, so any integrator saving cards was receiving webhooks it could not verify.

### Added

- `card_token.created` and `card_token.failed` on `WebhookEventType`.
- The saved card on `WebhookEvent`: `tokenizationId`, `cardToken`, `cardBrand`, `cardLast4`, `cardExpMonth`, `cardExpYear`, with their snake_case counterparts typed on `WebhookPayload`. Reading the card no longer means reaching into `raw`.

## [0.4.0] - 2026-10-31

### Fixed

- A billing `country` is now matched without regard to case, and the upper-cased value is what gets signed and sent. `us` satisfied neither this SDK's check nor the server's, so `usState` and `postalCode` were quietly dropped and the charge reached the gateway with no address the issuer could verify — an AVS result of "not supplied" on a payment it might otherwise have approved. `US` and `us` are now the same country.
- A United States or Canadian address missing its state or postal code is refused before the request leaves, with `GetpayinValidationError` naming the field, instead of returning a 422 about a field the caller had no way to know was conditional.

### Added

- `GetpayinValidationError`, thrown when parameters cannot produce a valid call. Carries `field`, the SDK name of the offending input.
- `UsBillingAddress` and `CaBillingAddress`, for a caller who knows the country at compile time and wants the conditional fields required by the type. `BillingAddress` keeps them optional because a `country` typed as `string` satisfies every arm of a union, so TypeScript cannot express the rule on its own.

## [0.3.0] - 2026-10-29

### Added

- Wallets beside the hosted card fields: `wallets` and `wallet` on `loadFields`, plus `walletready` / `walleterror` events and a `WalletMethod` type. The fields tokenise a card and nothing else, so a wallet comes from a second widget mounted beside them, offering that method alone. A payer who uses it never calls `pay()`, so its outcome arrives as a `success` or `declined` event. Google Pay works on your own origin; Apple Pay needs the domain showing the button verified with Apple first, which is a one-off step per integration.
- `success` and `declined` on `FieldsEventMap`. The SDK has always emitted them; they were missing from the type, which wallets make load-bearing because a wallet result has no promise to return through.

## [0.2.0] - 2026-10-28

### Added

- Hosted card fields: a `@getpayin/getpayin/fields` entry point (`loadFields`, `loadFieldsSdk`) that mounts GetPayIn's card fields in your own page, fully typed, plus `mode: 'fields'` on `invoices.create` and the `fields` block it returns. It is a separate entry point because it runs in the payer's browser and must never pull in the signing code the main export holds; the browser bundle contains no reference to `hashToken`. The SDK script itself is loaded from GetPayIn rather than vendored, so it cannot drift from the API it talks to. Wallets stay on `checkoutUrl`: Apple Pay needs the serving domain verified, and that domain is GetPayIn's.
- Optional `tokenize` field on `invoices.create` (`tokenize?: boolean`), and `tokenizationId` on the result. Keeps the payer's card as well as charging it — one checkout, one authorization — instead of running a separate `cards.tokenize` and taking a second hold. Like `paymentMode` and `iframe` it is an unsigned passthrough, so adopting it does not change the string an existing integration signs; a golden-signature fixture pins that. The payer's "save my card" consent governs the card, not the sale: unticked, the payment still completes and no card is kept.
- Optional `iframe` field on `invoices.create` (`iframe?: boolean | number`). Like `paymentMode`, it is an unsigned passthrough — sent in the request body but excluded from the HMAC signature. Set `iframe: true` to request a checkout suitable for embedding.
- Retry with exponential backoff and full jitter for transient failures (429, 5xx, network errors, timeouts), honoring `Retry-After`. Only replay-safe requests are retried — GETs, calls carrying an `Idempotency-Key`, and pure reads such as `payments.checkStatus`. Charges are never replayed.
- `maxRetries` client option (default `2`; `0` disables).
- `GetpayinApiError.retryAfterMs` and `GetpayinApiError.isRateLimited`.
- `User-Agent: getpayin-js/<version> node/<version>` on every request.
- `RevokeTokenParams` type, exported.
- Tooling: ESLint, Prettier, coverage thresholds, `publint` + `attw` export validation, and a smoke test that loads the built `dist/` in both ESM and CJS.

### Fixed

- **Security:** `hashToken` was serialized in plaintext by `JSON.stringify(client)` and shown by `console.log(client)`, once per resource namespace. It is now a non-enumerable property.
- **Packaging:** CJS consumers resolved to ESM type declarations ("masquerading as ESM"). The `exports` map now declares `types` per format, pointing CJS at `index.d.cts`.
- An already-aborted `AbortSignal` was ignored and the request was sent anyway — meaning a charge could execute after the caller cancelled.

### Changed

- `timeoutMs` now applies per attempt rather than per call; with retries, total wall time can exceed it.
- `EndpointSpec` / `FieldSpec` are parameterised by the request type, so a field name that does not exist on the params interface is a compile error.

### Removed

- `refund_amount` / `refund_currency` from `WebhookPayload` and `WebhookEvent`. The server never sends them, so they were always `undefined`.

## [0.1.0]

### Added

- Initial release: checkouts, payment operations, VCC charges, card tokenization, recurring mandates, and webhook signature verification.
