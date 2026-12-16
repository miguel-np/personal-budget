function localOpenAiLimitMessage(retryAfter: string | null): string {
  const seconds = retryAfter && /^[1-9]\d?$/u.test(retryAfter) ? Number(retryAfter) : 0;
  // The local admission gate has a one-minute window; do not estimate from other values.
  const nextStep = seconds > 0 && seconds <= 60
    ? 'Espera al menos ' + seconds + (seconds === 1 ? ' segundo.' : ' segundos.')
    : 'Vuelve a intentarlo más tarde.';
  return 'Se ha alcanzado el límite local de uso de OpenAI. ' + nextStep + ' Confirma de nuevo antes de enviar.';
}

export function assistantRequestError(provider: string, response: Pick<Response, 'status' | 'headers'>, code: string | undefined): string | undefined {
  if (provider === 'openai' && response.status === 429 && code === 'AI_PROVIDER_RATE_LIMITED') {
    return localOpenAiLimitMessage(response.headers.get('Retry-After'));
  }
  return provider === 'ollama' && response.status === 503 && code === 'AI_UNAVAILABLE'
    ? 'Ollama no pudo responder. Comprueba que Ollama está en ejecución y que el modelo elegido está instalado. Luego pulsa «Consultar en local». Tu pregunta sigue en el formulario.'
    : undefined;
}
