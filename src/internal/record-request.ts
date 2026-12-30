import { buildSignatureV2 } from '../signature';
import { flattenSignableFields } from './sign-request';
import type { SignableValue } from './sign-request';
import { serverTrim } from './trim';

type Fields = Readonly<Record<string, SignableValue>>;

/**
 * Trim every text value the way the server does, at any depth, and drop a
 * field that is `undefined` or `null`. Numbers stay numbers so a JSON body
 * carries `"price": 12345`, and the signature still reads them as text.
 */
function trimValue(value: SignableValue): SignableValue {
  if (typeof value === 'string') {
    return serverTrim(value);
  }

  if (Array.isArray(value)) {
    return value.map((element) => trimValue(element as SignableValue));
  }

  if (value !== null && typeof value === 'object') {
    return trimFields(value as Fields);
  }

  return value;
}

function trimFields(fields: Fields): Record<string, SignableValue> {
  const trimmed: Record<string, SignableValue> = {};

  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) {
      trimmed[name] = trimValue(value);
    }
  }

  return trimmed;
}

/**
 * The body of a signed POST or PATCH on a version 2 only endpoint (products and
 * customers): the trimmed fields, the public `token` and `signature_v2`.
 *
 * `signedOnly` holds values the signature covers that travel in the URL and not
 * in the body, such as the `product` id; they are signed as given, untrimmed,
 * because the server reads them from the route.
 */
export function signedJsonBody(
  operation: string,
  fields: Fields,
  signedOnly: Readonly<Record<string, string>>,
  publicToken: string,
  hashToken: string,
): Record<string, unknown> {
  const body = trimFields(fields);

  return {
    ...body,
    token: publicToken,
    signature_v2: buildSignatureV2(
      'request',
      { ...flattenSignableFields(body), ...signedOnly },
      hashToken,
      operation,
    ),
  };
}

/**
 * The query string of a signed GET or DELETE: the trimmed fields as text, the
 * public `token` and `signature_v2`. `signedOnly` is as for {@link signedJsonBody},
 * and also holds a value the server signs when it is absent, such as `page`.
 * The HTTP layer percent-encodes the values, so a `+`, `/` or `=` in the
 * signature survives the trip.
 */
export function signedQuery(
  operation: string,
  fields: Fields,
  signedOnly: Readonly<Record<string, string>>,
  publicToken: string,
  hashToken: string,
): Record<string, string> {
  const sent = flattenSignableFields(trimFields(fields));

  return {
    ...sent,
    token: publicToken,
    signature_v2: buildSignatureV2('request', { ...sent, ...signedOnly }, hashToken, operation),
  };
}
