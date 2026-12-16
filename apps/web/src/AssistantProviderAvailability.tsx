export function ProviderAvailability({ checked, hasProviders, error, localSelected, ready, busy, onRetry }: {
  checked: boolean;
  hasProviders: boolean;
  error: string;
  localSelected: boolean;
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
      {loading || ready ? <p className="muted-copy" role="status">{loading ? 'Comprobando Ollama…' : 'Ollama detecta el modelo seleccionado.'}</p> : null}
    </div>;
  }
  if (error) return <div className="notice notice-error" role="alert">
    <div><strong>No se pudo consultar la disponibilidad de los proveedores</strong><p>{error}</p></div>
    <button className="button secondary" type="button" onClick={onRetry}>Reintentar proveedores</button>
  </div>;
  if (!checked) return <p className="muted-copy" role="status">Comprobando proveedores…</p>;
  if (!hasProviders) return <p className="muted-copy">No hay proveedores configurados. Revisa la configuración para habilitar las consultas.</p>;
  return null;
}
