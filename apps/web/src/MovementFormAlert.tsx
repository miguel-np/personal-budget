import type { ReactNode } from 'react';
import { FeedbackMessage } from './AsyncStates.js';

export function FormAlert({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <FeedbackMessage tone={error ? 'error' : 'success'}>{children}</FeedbackMessage>;
}
