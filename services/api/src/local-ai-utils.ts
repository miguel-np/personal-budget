import { LocalAiCancelledError, LocalAiUnavailableError } from './local-ai-types.js';

function isLoopback(value: string): boolean {
  try {
    const url = new URL(value);
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) &&
      (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '';
  } catch { return false; }
}
function urlWithPath(baseURL: string, path: string): string {
  return new URL(path, baseURL.endsWith('/') ? baseURL : baseURL + '/').toString();
}
function sanitizeNarrative(value: string): string {
  return value.replace(/\d+(?:[.,]\d+)*(?:\s?%)?/g, 'el valor mostrado en los resultados')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, 3_000);
}
function sanitizeWebNarrative(value: string): string {
  return value.replace(/https?:\/\/\S+/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+/g, ' ').trim().slice(0, 3_000);
}
function isTimeoutSignal(signal: AbortSignal): boolean {
  const reason = signal.reason as { name?: string } | undefined;
  return reason?.name === 'TimeoutError';
}
function errorForAbort(signal: AbortSignal): Error {
  return isTimeoutSignal(signal) ? new LocalAiUnavailableError() : new LocalAiCancelledError();
}
function cleanBoundedText(value: string, maxLength: number): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, maxLength);
}

export { cleanBoundedText, errorForAbort, isLoopback, sanitizeNarrative, sanitizeWebNarrative, urlWithPath };
