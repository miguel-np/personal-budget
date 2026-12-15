export type ReviewHref = '/review' | `/review?month=${string}`;

export function monthInLocation(search: string): string | null {
  const month = new URLSearchParams(search).get('month');
  return month && /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(month) ? month : null;
}

export function reviewDestination(startDate: string, endDate: string, today: string): { href: ReviewHref; text: string } {
  const month = startDate.slice(0, 7);
  if (month !== endDate.slice(0, 7) || startDate > today) {
    return { href: '/review', text: 'Abrir revisión financiera' };
  }
  return { href: `/review?month=${month}`, text: 'Revisar el mes' };
}

export function dateForMonthlyReview(search: string, today: string): string {
  const month = monthInLocation(search);
  return month && month < today.slice(0, 7) ? month + '-01' : today;
}
