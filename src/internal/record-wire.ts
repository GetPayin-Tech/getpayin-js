import type { Money, Page, PageMeta, StatsRange } from '../record-types';
import type { RawListAnswer, RawPageMeta } from './record-client';

export interface RawRange {
  from: string | null;
  to: string | null;
  timezone: string;
}

export interface RawMoney {
  currency: string;
  amount: number;
}

export function mapRange(raw: RawRange): StatsRange {
  return { from: raw.from ?? null, to: raw.to ?? null, timezone: raw.timezone };
}

export function mapMoney(raw: readonly RawMoney[] | undefined): Money[] {
  return (raw ?? []).map((entry) => ({ currency: entry.currency, amount: entry.amount }));
}

export function mapMeta(raw: RawPageMeta): PageMeta {
  return {
    currentPage: raw.current_page,
    lastPage: raw.last_page,
    perPage: raw.per_page,
    total: raw.total,
  };
}

/** A list answer with its records mapped one by one. */
export function mapPage<R, T>(answer: RawListAnswer<R>, map: (raw: R) => T): Page<T> {
  return { data: (answer.data ?? []).map(map), meta: mapMeta(answer.meta) };
}

/** Map an optional series, leaving it out when the answer has none. */
export function mapSeries<R, T>(
  raw: readonly R[] | undefined,
  map: (entry: R) => T,
): T[] | undefined {
  return raw === undefined ? undefined : raw.map(map);
}
