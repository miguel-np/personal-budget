export interface ReviewFocus {
  finish(): boolean;
  dispose(): void;
}

/** Preserve a deliberate focus move even if its destination later disappears. */
export function trackReviewFocus(owner: HTMLElement): ReviewFocus {
  const document = owner.ownerDocument;
  const ownsCurrentFocus = () => document.activeElement === owner || document.activeElement === document.body;
  let moved = !ownsCurrentFocus();
  let tracking = true;
  function onFocus(event: FocusEvent): void {
    if (event.target !== owner && event.target !== document.body) moved = true;
  }
  function dispose(): void {
    document.removeEventListener('focusin', onFocus);
    tracking = false;
  }
  document.addEventListener('focusin', onFocus);
  return {
    finish() {
      const owned = tracking && !moved && ownsCurrentFocus();
      dispose();
      return owned;
    },
    dispose,
  };
}
