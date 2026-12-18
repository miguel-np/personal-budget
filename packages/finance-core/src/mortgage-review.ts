import { isIsoDate } from './date-range.js';

export interface MortgageReview {
  readonly referenceMonth: string;
  readonly published: string;
  readonly review: string;
  readonly paymentMinor: number;
  /** Rates in thousandths of a percentage point. */
  readonly euribor: number;
  readonly spread: number;
  readonly nominal: number;
}

function valid(point: MortgageReview, today: string) {
  return /^\d{4}-(0[1-9]|1[0-2])$/u.test(point.referenceMonth) && point.referenceMonth >= '1999-01' &&
    isIsoDate(point.published) && isIsoDate(point.review) &&
    point.referenceMonth < point.published.slice(0, 7) && point.published <= point.review && point.review <= today &&
    Number.isSafeInteger(point.paymentMinor) && point.paymentMinor > 0 &&
    [point.euribor, point.spread, point.nominal].every(value => Number.isInteger(value) && Math.abs(value) < 100_000);
}

export function compareMortgageReviews(first: MortgageReview, last: MortgageReview, today: string) {
  if (!isIsoDate(today) || !valid(first, today) || !valid(last, today) ||
      first.referenceMonth >= last.referenceMonth || first.review >= last.review || first.published >= last.published) return null;
  return {
    paymentDeltaMinor: last.paymentMinor - first.paymentMinor,
    euriborDelta: last.euribor - first.euribor,
    spreadDelta: last.spread - first.spread,
    nominalDelta: last.nominal - first.nominal,
  };
}
