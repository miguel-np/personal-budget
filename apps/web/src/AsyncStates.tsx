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
    <div className={'form-alert' + (tone === 'error' ? ' error' : tone === 'warning' ? ' warning' : '')}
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
      <span className="empty-symbol" aria-hidden="true" />
      <h3>{title}</h3>
      <p>{body}</p>
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}
