import { GetpayinValidationError } from '../errors';

/**
 * The hashToken to verify with: the override when one is given, else the
 * client's. An override must be a non-empty string, as the client's own
 * hashToken must be, and anything else throws {@link GetpayinValidationError}.
 */
export function resolveHashToken(override: unknown, fallback: string): string {
  if (override === undefined) {
    return fallback;
  }

  if (typeof override !== 'string' || override.trim() === '') {
    throw new GetpayinValidationError(
      'hashToken is required and must be a non-empty string.',
      'hashToken',
    );
  }

  return override;
}
