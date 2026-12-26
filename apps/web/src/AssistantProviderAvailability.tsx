import type { ProviderId, ProviderModel, ProviderStatus } from './assistant-provider-types.js';

export function providerSetupMissing(providers: readonly ProviderStatus[] | undefined): boolean {
  return providers?.every(provider => provider.configured === false &&
    (provider.status === 'disabled' || provider.status === 'not_configured')) ?? false;
}

export function ProviderAvailability({ checked, setupMissing, localOnly, error, localSelected, localDetected, ready, busy, onRetry }: {
  checked: boolean;
  setupMissing: boolean;
  localOnly: boolean;
  error: string;
  localSelected: boolean;
  localDetected: boolean;
  ready: boolean;
  busy: boolean;
  onRetry: () => void;
}) {
  if (localSelected) {
    const loading = !checked && !error;
    return <div className="assistant-provider-recheck">
      {error ? <div className="notice notice-error" role="alert">
        <div><strong>No se pudo consultar la disponibilidad de los proveedores</strong><p>{error}</p></div>
      </div> : null}
      <button className="button secondary" type="button" aria-disabled={loading || busy} onClick={onRetry}>Volver a comprobar Ollama</button>
      {loading || ready ? <p className="muted-copy" role="status">{loading ? 'Comprobando Ollama…' : localDetected ? 'Ollama detecta el modelo seleccionado.' : 'Ollama indica disponibilidad; no hay evidencia de detección comprobable.'}</p> : null}
    </div>;
  }
  if (error) return <div className="notice notice-error" role="alert">
    <div><strong>No se pudo consultar la disponibilidad de los proveedores</strong><p>{error}</p></div>
    <button className="button secondary" type="button" onClick={onRetry}>Reintentar proveedores</button>
  </div>;
  if (!checked) return <p className="muted-copy" role="status">Comprobando proveedores…</p>;
  if (setupMissing) return <div className="assistant-provider-recheck">
    <p className="muted-copy" role="status">
      {localOnly ? 'No hay un proveedor local habilitado y configurado.' : 'No hay proveedores habilitados y configurados.'}
      {' '}Puedes seguir usando las tareas sin IA.
    </p>
    <a href="/settings#settings-services">Revisar el estado de los servicios</a>
  </div>;
  return null;
}

export function providerIsReady(
  provider: ProviderId | '',
  selectedProvider: ProviderStatus | undefined,
  selectedModel: ProviderModel | undefined,
): boolean {
  if (provider === 'ollama') return selectedProvider?.status === 'available' && selectedModel?.status === 'available';
  return selectedProvider?.configured === true &&
    (selectedProvider.status === 'configured' || selectedProvider.status === 'available') &&
    (selectedModel?.status === 'configured' || selectedModel?.status === 'available');
}

function availabilityMessage(
  provider: ProviderId,
  selectedProvider: ProviderStatus | undefined,
  selectedModel: ProviderModel | undefined,
): string {
  if (selectedProvider?.status === 'disabled') {
    return provider === 'ollama'
      ? 'Ollama está desactivado en la configuración. Puedes seguir usando la aplicación sin IA.'
      : 'Este proveedor está desactivado en la configuración.';
  }
  if (selectedProvider?.status === 'not_configured') {
    if (provider.startsWith('custom-')) return 'Falta la clave de este proveedor en el servidor.';
    return provider === 'openai'
      ? 'OpenAI no está configurado. Añade OPENAI_API_KEY y OPENAI_MODEL o OPENAI_MODELS en .env; nunca compartas la clave.'
      : 'Activa AI_ENABLED, configura OLLAMA_MODEL y arranca Ollama en el mismo entorno local.';
  }
  if (!selectedModel && selectedProvider?.models.some(model => providerIsReady(provider, selectedProvider, model))) {
    return 'Selecciona un modelo para continuar.';
  }
  if (provider === 'ollama' && (selectedProvider?.status === 'model_missing' || selectedModel?.status === 'model_missing')) {
    return 'El modelo configurado no está instalado en Ollama. Descárgalo localmente o configura otro modelo y vuelve a comprobar Ollama.';
  }
  if (selectedModel?.status === 'configured') {
    return 'Configurado. La conexión se comprobará al enviar esta consulta; no se realiza ninguna llamada automática al abrir esta pantalla.';
  }
  return provider === 'ollama'
    ? 'Ollama no está disponible. Comprueba que esté en marcha, espera unos segundos y vuelve a comprobar.'
    : 'El proveedor no está disponible. Comprueba su configuración y vuelve a intentarlo.';
}

export function AvailabilityNotice({
  provider, ready, selectedProvider, selectedModel,
}: {
  provider: ProviderId | '';
  ready: boolean;
  selectedProvider: ProviderStatus | undefined;
  selectedModel: ProviderModel | undefined;
}) {
  if (!provider || ready) return null;
  return <p className="form-alert" role="status">{availabilityMessage(provider, selectedProvider, selectedModel)}</p>;
}
