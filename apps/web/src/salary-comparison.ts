import { parseEuros } from './income-scenario.js';

export function annualGross(amount: string, basis: string): number | null {
  const cents = parseEuros(amount);
  if (cents === undefined || !['annual', '12', '14'].includes(basis)) return null;
  return cents * (basis === 'annual' ? 1 : Number(basis));
}

export function compareGross(current: string, currentBasis: string, offer: string, offerBasis: string, confirmed: boolean) {
  const currentMinor = annualGross(current, currentBasis);
  const offerMinor = annualGross(offer, offerBasis);
  if (currentMinor === null || offerMinor === null || !confirmed) return null;
  return { currentMinor, offerMinor, differenceMinor: offerMinor - currentMinor };
}
