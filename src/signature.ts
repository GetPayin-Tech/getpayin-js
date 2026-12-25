import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * What a version 2 signature was made for. The context is the first line of the
 * signed text, so a signature made for one purpose never verifies as another:
 * `webhook` for webhook deliveries, `redirect` for the browser return link,
 * `app_return` for a mobile app's return link, and `request` for calls you make.
 */
export type SignatureContext = 'webhook' | 'redirect' | 'app_return' | 'request';

/**
 * Build a GetPayin signature: HMAC-SHA256 over the empty-string concatenation of
 * the already-stringified, already-ordered values, base64-encoded. This mirrors
 * `ExternalPaymentIntegration::buildSignatureString()` on the server
 * (`base64_encode(hash_hmac('sha256', implode('', $data), $hashToken, true))`).
 *
 * Callers are responsible for supplying values in the exact wire order and
 * coercing them with {@link coerceToString}.
 */
export function buildSignature(orderedValues: readonly string[], hashToken: string): string {
  const concatenated = orderedValues.join('');

  return createHmac('sha256', hashToken).update(concatenated, 'utf8').digest('base64');
}

/**
 * Constant-time comparison of two signature strings, equivalent to PHP's
 * `hash_equals`. Returns false for length mismatches without leaking timing.
 */
export function signaturesEqual(a: string, b: string): boolean {
  const bufferA = Buffer.from(a, 'utf8');
  const bufferB = Buffer.from(b, 'utf8');

  if (bufferA.length !== bufferB.length) {
    return false;
  }

  return timingSafeEqual(bufferA, bufferB);
}

/**
 * Escape one value for the version 2 signed text: a backslash becomes `\\`, a
 * newline `\n` and a carriage return `\r`, so no value can introduce a line
 * separator of its own.
 */
export function escapeSignatureValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

/**
 * The exact text a version 2 signature covers. The first line is the context,
 * followed by `:<operation>` when an operation is given (requests name the
 * route they are made for, for example `request:integration.v2.init`; webhooks
 * and return links name none). Every other line is `field=value`, sorted by
 * field name in plain byte order so the order the caller built the fields in
 * cannot change the result. Lines are joined with `\n`, with no trailing newline.
 *
 * `fields` holds already-stringified values: a missing value is the empty
 * string, and a field that was never sent has no entry at all.
 */
export function canonicalSignaturePayload(
  context: SignatureContext,
  fields: Readonly<Record<string, string>>,
  operation?: string,
): string {
  const header =
    operation !== undefined && operation.trim() !== '' ? `${context}:${operation}` : context;
  const names = Object.keys(fields).sort((a, b) =>
    Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')),
  );

  return [
    header,
    ...names.map((name) => `${name}=${escapeSignatureValue(fields[name] ?? '')}`),
  ].join('\n');
}

/**
 * Build a version 2 GetPayin signature: HMAC-SHA256 over
 * {@link canonicalSignaturePayload}, base64-encoded. This matches
 * the version 2 signature GetPayIn builds.
 */
export function buildSignatureV2(
  context: SignatureContext,
  fields: Readonly<Record<string, string>>,
  hashToken: string,
  operation?: string,
): string {
  return createHmac('sha256', hashToken)
    .update(canonicalSignaturePayload(context, fields, operation), 'utf8')
    .digest('base64');
}
