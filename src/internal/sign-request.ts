import { coerceToString } from '../coerce';
import { GetpayinValidationError } from '../errors';
import { buildSignature, buildSignatureV2 } from '../signature';
import type { BillingAddress, PaymentItem } from '../types';
import type { EndpointSpec } from './fieldOrders';
import { asciiUpperCase, serverTrim } from './trim';

type Append = (value: unknown, wireKey: string, signed: boolean, uppercase?: boolean) => void;

/** One entry of `items` as it goes over the wire. */
export interface WireItem {
  product_id: string;
  quantity: number;
}

/** A signed request body: text fields, and `items` as a list. */
export type SignedBody = Record<string, string | WireItem[]>;

const MAX_ITEMS = 50;
const MAX_ITEM_QUANTITY = 10_000;
const MAX_PRODUCT_ID_LENGTH = 64;

/**
 * A value that can be signed: text, a number, a boolean, nothing, or a list or
 * object of those, which is signed one line per element.
 */
export type SignableValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | readonly SignableValue[]
  | { readonly [key: string]: SignableValue };

/** The one field the server does not trim: the value you chose is the value it keeps. */
const UNTRIMMED_FIELDS: ReadonlySet<string> = new Set(['return_state']);

/**
 * Turn a camelCase SDK request object into the signed wire body for an
 * {@link EndpointSpec}. The returned object is ready to POST as JSON: it
 * contains the endpoint's fields (snake_case), the public `token`, and both
 * signatures: `signature` (version 1) and `signature_v2` (version 2, bound to
 * the endpoint's operation name).
 *
 * Both signatures are built from the same coerced, trimmed strings that go into
 * the body, skipping fields the caller did not provide, exactly how GetPayIn
 * reconstructs them. Version 1
 * concatenates them in the spec's order; version 2 names each one and sorts
 * them. Sending both lets one SDK call work against an integration that still
 * accepts version 1 and one that requires version 2.
 *
 * Every text value is trimmed the way the server trims it before it verifies
 * (see {@link serverTrim}), except `return_state`, and a value that is empty
 * after trimming is sent and signed as empty.
 */
export function buildSignedBody<P extends object>(
  spec: EndpointSpec<P>,
  input: P,
  publicToken: string,
  hashToken: string,
): SignedBody {
  const signedValues: string[] = [];
  const signedFields: Record<string, string> = {};
  const body: SignedBody = {};

  const append: Append = (value, wireKey, signed, uppercase = false) => {
    if (value === undefined || value === null) {
      return;
    }

    const stringValue = normalizeText(coerceToString(value), wireKey, uppercase);
    body[wireKey] = stringValue;

    if (signed) {
      signedValues.push(stringValue);
      signedFields[wireKey] = stringValue;
    }
  };

  const params = spec.countryStateBlock ? withNormalizedCountry(input) : input;

  const address = params as Partial<BillingAddress>;

  if (spec.countryStateBlock) {
    assertCountryStateBlock(address);
  }

  const appendBlock = (): void => {
    if (spec.countryStateBlock) {
      appendCountryStateBlock(address, append);
    }
  };

  for (const field of spec.fields) {
    const value = params[field.sdk];

    if (field.items === true) {
      appendItems(value, field.wire, body, signedValues, signedFields);
    } else if (!(field.skipBlank === true && isBlank(value))) {
      append(value, field.wire, field.signed !== false, field.uppercase === true);
    }

    if (field.wire === spec.countryStateAfter) {
      appendBlock();
    }
  }

  if (spec.countryStateAfter === undefined) {
    appendBlock();
  }

  return {
    ...body,
    token: publicToken,
    signature: buildSignature(signedValues, hashToken),
    signature_v2: buildSignatureV2('request', signedFields, hashToken, spec.operation),
  };
}

/** A value the server reads as not sent: nothing, or text that is empty once trimmed. */
function isBlank(value: unknown): boolean {
  return (
    value === undefined || value === null || (typeof value === 'string' && serverTrim(value) === '')
  );
}

/**
 * Add the `items` list: checked against the server's rules (1 to 50 entries, each
 * a saved product's id and a whole quantity from 1 to 10000), sent as a list of
 * `{product_id, quantity}`, and signed one `product_id` and one `quantity` per
 * entry in list order, which is how the server flattens it. A null or missing
 * list is not sent. An empty list is refused here as it is by the server.
 */
function appendItems(
  value: unknown,
  wireKey: string,
  body: SignedBody,
  signedValues: string[],
  signedFields: Record<string, string>,
): void {
  if (value === undefined || value === null) {
    return;
  }

  const entries = assertItems(value);

  body[wireKey] = entries;

  entries.forEach((entry, position) => {
    const quantity = String(entry.quantity);

    signedValues.push(entry.product_id, quantity);
    signedFields[`${wireKey}.${position}.product_id`] = entry.product_id;
    signedFields[`${wireKey}.${position}.quantity`] = quantity;
  });
}

function assertItems(value: unknown): WireItem[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ITEMS) {
    throw new GetpayinValidationError(
      `\`items\` must be a list of 1 to ${MAX_ITEMS} entries.`,
      'items',
    );
  }

  return value.map((entry: Partial<PaymentItem> | null, position) => {
    const productId = typeof entry?.productId === 'string' ? serverTrim(entry.productId) : '';
    const quantity = entry?.quantity;

    if (productId === '' || Array.from(productId).length > MAX_PRODUCT_ID_LENGTH) {
      throw new GetpayinValidationError(
        `items[${position}].productId must be the id of a saved product, at most ${MAX_PRODUCT_ID_LENGTH} characters.`,
        'items',
      );
    }

    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_ITEM_QUANTITY
    ) {
      throw new GetpayinValidationError(
        `items[${position}].quantity must be a whole number from 1 to ${MAX_ITEM_QUANTITY}.`,
        'items',
      );
    }

    return { product_id: productId, quantity };
  });
}

/**
 * The version 2 signature for a call you build yourself, from its fields by
 * wire name. Values are trimmed like the server trims them (except
 * `return_state`) and lists are expanded one line per element: `images: ['a', 'b']`
 * signs as `images.0=a` and `images.1=b`, an empty list as `images=`, and a list
 * of objects as `items.0.product_id=…`. A field that is `undefined` or `null` is
 * left out, as a field that was never sent.
 *
 * `operation` is the operation name GetPayIn gives the endpoint, for example
 * `integration.v2.init`.
 */
export function buildRequestSignatureV2(
  operation: string,
  fields: Readonly<Record<string, SignableValue>>,
  hashToken: string,
): string {
  return buildSignatureV2('request', flattenSignableFields(fields), hashToken, operation);
}

/**
 * The lines a version 2 signature is made of for a set of fields: one entry per
 * value, trimmed, with lists and objects expanded by position or key and a
 * field that is `undefined` or `null` left out.
 */
export function flattenSignableFields(
  fields: Readonly<Record<string, SignableValue>>,
): Record<string, string> {
  const flat: Record<string, string> = {};

  for (const [name, value] of Object.entries(fields)) {
    flattenSignableValue(name, value, flat);
  }

  return flat;
}

function flattenSignableValue(
  name: string,
  value: SignableValue,
  out: Record<string, string>,
): void {
  if (value === undefined || value === null) {
    return;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      out[name] = '';
    }

    value.forEach((element, position) => {
      flattenSignableValue(`${name}.${position}`, element as SignableValue, out);
    });

    return;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value);

    if (entries.length === 0) {
      out[name] = '';
    }

    for (const [key, element] of entries) {
      flattenSignableValue(`${name}.${key}`, element, out);
    }

    return;
  }

  out[name] = normalizeText(coerceToString(value), name, false);
}

/**
 * The text the server will read for one value: trimmed (except `return_state`)
 * and, for a field the server upper-cases before it verifies, upper-cased the
 * way PHP does.
 */
function normalizeText(text: string, wireKey: string, uppercase: boolean): string {
  const trimmed = UNTRIMMED_FIELDS.has(wireKey) ? text : serverTrim(text);

  return uppercase ? asciiUpperCase(trimmed) : trimmed;
}

/**
 * Upper-case the billing country so the United States and Canada are recognised however the
 * caller spelled them.
 *
 * The country is matched exactly here and again on the server, so `us` used to satisfy neither:
 * the state and postal code were quietly left out of the request, and the charge reached the
 * gateway with no address for the issuer to verify. The two spellings now mean the same country,
 * and the upper-cased value is the one signed and sent, so the server rebuilds the same signature.
 */
function withNormalizedCountry<P extends object>(input: P): P {
  const country = (input as Partial<BillingAddress>).country;

  if (typeof country !== 'string') {
    return input;
  }

  const normalized = asciiUpperCase(serverTrim(country));

  return normalized === country ? input : { ...input, country: normalized };
}

/**
 * Refuse a United States or Canadian billing address that is missing the state or postal code the
 * gateway checks against the card, naming the field that is absent.
 *
 * Failing here rather than at the server turns a 422 about a field the caller did not know was
 * conditional into a message that names it, and it is the only guard that holds: the types cannot
 * express "required when country is US", because a country typed as `string` satisfies every arm
 * of a union.
 */
function assertCountryStateBlock(input: Partial<BillingAddress>): void {
  if (input.country === 'US') {
    requirePresent(input.usState, 'usState', 'United States');
    requirePresent(input.postalCode, 'postalCode', 'United States');

    return;
  }

  if (input.country === 'CA') {
    requirePresent(input.canadaState, 'canadaState', 'Canadian');
    requirePresent(input.postalCode, 'postalCode', 'Canadian');
  }
}

function requirePresent(value: string | undefined, field: string, country: string): void {
  if (typeof value === 'string' && value.trim() !== '') {
    return;
  }

  throw new GetpayinValidationError(
    `A ${country} billing address requires \`${field}\`; the card issuer checks it against the card.`,
    field,
  );
}

function appendCountryStateBlock(input: Partial<BillingAddress>, append: Append): void {
  if (input.country === 'US') {
    append(input.usState, 'us_state', true);
    append(input.postalCode, 'postal_code', true);

    return;
  }

  if (input.country === 'CA') {
    append(input.canadaState, 'canada_state', true);
    append(input.postalCode, 'postal_code', true);
  }
}
