/**
 * Every `invoice_status` a webhook or return link can carry: the paid statuses,
 * plus the authorization statuses a payment that is only held reports.
 */
const KNOWN_INVOICE_STATUSES: ReadonlySet<string> = new Set([
  'UNPAID',
  'PARTIALLY_PAID',
  'PARTIALLY_CAPTURED',
  'PAID',
  'VOIDED',
  'REVERSED',
  'REFUNDED',
  'PARTIALLY_REFUNDED',
  'AUTHORIZED',
  'CAPTURED',
]);

/**
 * Whether the four fields every webhook and return link signs have the shape
 * the server really sends: `success` is `0` or `1`, `invoice_id` is a positive
 * whole number, `invoice_status` is one of the known statuses, and `message` is
 * text or absent.
 *
 * Version 2 binds each value to its field and to the event, so the SDK trusts
 * more fields under it. Under version 1 the core fields are held to their real
 * shapes before the signature is compared.
 */
export function hasValidCoreShape(fields: {
  success: unknown;
  invoiceId: unknown;
  invoiceStatus: unknown;
  message: unknown;
}): boolean {
  const { success, invoiceId, invoiceStatus, message } = fields;

  const successOk = success === 0 || success === 1 || success === '0' || success === '1';
  const invoiceIdOk =
    (typeof invoiceId === 'number' && Number.isSafeInteger(invoiceId) && invoiceId > 0) ||
    (typeof invoiceId === 'string' && /^[1-9][0-9]{0,17}$/.test(invoiceId));
  const statusOk = typeof invoiceStatus === 'string' && KNOWN_INVOICE_STATUSES.has(invoiceStatus);
  const messageOk = message === undefined || message === null || typeof message === 'string';

  return successOk && invoiceIdOk && statusOk && messageOk;
}
