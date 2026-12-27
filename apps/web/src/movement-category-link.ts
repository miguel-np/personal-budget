export const statementImportHeadingId = 'import-statement';
export const statementImportHref = '/movements#' + statementImportHeadingId;

export function movementCategoryFromLocation(): string {
  if (window.location.pathname !== '/movements') return 'all';
  const params = new URLSearchParams(window.location.search);
  const categoryId = params.get('categoryId')?.trim();
  return categoryId && categoryId.length <= 128 ? categoryId : 'all';
}

export function focusMovementRoute(route: string, previousRoute: { current: string }): void {
  if (previousRoute.current !== route || movementCategoryFromLocation() !== 'all') {
    previousRoute.current = route;
    const pageHeading = document.querySelector<HTMLHeadingElement>('.page-header h1');
    if (pageHeading) {
      pageHeading.focus({ preventScroll: true });
      pageHeading.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' });
    }
  }
  document.querySelector<HTMLElement>('.nav-list [aria-current="page"]')?.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: 'auto',
  });
}
