import { useLayoutEffect, useRef, useState } from 'react';
import { advancedCapabilityKeys, advancedCapabilityLabels, currentCapabilityObservation, type AdvancedModelCapability, type ModelEvidenceV1 } from './provider-model-evidence.js';
import type { CapabilityObservation, ProviderStatus } from './assistant-provider-types.js';

export function CompatibleProbe({ provider, model, evidence, onFailure, onObserved }: {
  provider: ProviderStatus; model: string; evidence: ModelEvidenceV1;
  onFailure: () => void;
  onObserved: (value: CapabilityObservation) => void;
}) {
  const declared = advancedCapabilityKeys.filter(key => evidence.advanced[key] === 'operator-declared');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => active.current?.abort(), []);
  async function check(capability: AdvancedModelCapability) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice('Comprobando…');
    try {
      const response = await fetch('/api/v1/assistant/check-capability', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ provider: provider.id, model, capability, confirmed: true }),
      });
      if (!response.ok) throw new Error();
      const { observation } = await response.json();
      if (!currentCapabilityObservation(observation) || observation.capability !== capability) throw new Error();
      if (!controller.signal.aborted) {
        onObserved(observation);
        setNotice('Comprobación correcta de ' + advancedCapabilityLabels[capability] + '.');
      }
    } catch {
      if (!controller.signal.aborted) {
        onFailure();
        setNotice('No se pudo comprobar la función. Puedes volver a intentarlo.');
      }
    } finally {
      active.current = null;
      setBusy(false);
    }
  }
  if (!declared.length) return null;
  return <div className="external-send-preview">
    <p>Al pulsar cada botón se envía «Synthetic capability check» a {provider.label}, modelo {model}.
      Se solicita una respuesta de prueba con un máximo de 128 tokens. Puede tener coste.
      No se incluye tu pregunta ni se ejecutan herramientas.</p>
    {declared.map(key => <button key={key} type="button" className="button" disabled={busy}
      onClick={() => void check(key)}>Enviar prueba de {advancedCapabilityLabels[key]}</button>)}
    <p role="status">{notice}</p>
  </div>;
}
