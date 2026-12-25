import { describe, expect, it } from 'vitest';
import {
  GetpayinApiError,
  GetpayinChargeAlreadySubmittedError,
  GetpayinChargeUnconfirmedError,
  GetpayinOutcomeUnknownError,
} from '../src/errors';
import { isTransient } from '../src/http';

describe('isTransient', () => {
  it.each([
    ['GetpayinOutcomeUnknownError', GetpayinOutcomeUnknownError],
    ['GetpayinChargeUnconfirmedError', GetpayinChargeUnconfirmedError],
    ['GetpayinChargeAlreadySubmittedError', GetpayinChargeAlreadySubmittedError],
  ])('never retries %s, even with a status the loop would retry', (_name, ErrorClass) => {
    expect(isTransient(new ErrorClass('unknown', { status: 503, raw: null }))).toBe(false);
    expect(isTransient(new ErrorClass('unknown', { status: 429, raw: null }))).toBe(false);
  });

  it('retries a plain 503 and 429', () => {
    expect(isTransient(new GetpayinApiError('down', { status: 503, raw: null }))).toBe(true);
    expect(isTransient(new GetpayinApiError('slow', { status: 429, raw: null }))).toBe(true);
  });
});
