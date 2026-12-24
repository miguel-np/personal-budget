import type { ReactNode } from 'react';

export type FeedbackTone = 'success' | 'error' | 'warning' | 'info';

export function FeedbackMessage({
  tone,
  title,
  children,
  action,
}: {
  tone: FeedbackTone;
  title?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={'form-alert ' + tone}
      role={tone === 'error' ? 'alert' : 'status'} aria-atomic="true">
      {title ? <strong>{title}</strong> : null}
      <div>{children}</div>
      {action ? <div className="feedback-message-action">{action}</div> : null}
    </div>
  );
}

export function LoadingState({ message = 'Cargando datos locales…', compact = false }: {
  message?: string;
  compact?: boolean;
}) {
  return (
    <div className={'loading-state' + (compact ? ' compact' : '')} role="status" aria-live="polite" aria-atomic="true">
      <span className="spinner" aria-hidden="true" />
      {message}
      {!compact && <span className="loading-preview" aria-hidden="true">
        <span /><span /><span /><span /><span /><span />
      </span>}
    </div>
  );
}

export function EmptyState({ title, body, action }: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <svg className="empty-symbol" aria-hidden="true" viewBox="0 0 64 48" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <path d="M7 43h50M12 12l23-7 9 31-23 7z" fill="var(--field-highlight)" />
        <rect x="22" y="10" width="29" height="33" rx="4" fill="var(--control-panel)" />
        <path d="M29 19h15m-15 6h10m-10 6h5M54 5V1m4 8h4" />
        <circle cx="49" cy="35" r="8" fill="var(--field-highlight)" />
        <path d="m55 41 5 5" />
      </svg>
      <h3>{title}</h3>
      <p>{body}</p>
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}
