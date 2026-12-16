import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ExternalSendPreview } from './ExternalSendPreview.js';

const OFFICIAL_DOMAINS = [
  'agenciatributaria.gob.es',
  'boe.es',
  'hacienda.gob.es',
  'petete.tributos.hacienda.gob.es',
  'serviciostelematicosext.hacienda.gob.es',
  'sede.tea.hacienda.gob.es',
  'lex.gal',
  'seg-social.es',
  'seg-social.gob.es',
  'xunta.gal',
  'cnmv.es',
  'bde.es',
] as const;

export function OfficialDomainHelp() {
  return <details className="assistant-model-details">
    <summary>Cómo se filtran los dominios oficiales</summary>
    <p className="section-footnote">Filtros de dominio disponibles: {OFFICIAL_DOMAINS.join(', ')}. El filtro se aplica en el backend sobre los resultados recibidos: no modifica el texto que recibe SearXNG. Vacío: sin filtro en modo general; todos los filtros oficiales en modo fiscal. Aunque el filtro agrupe subdominios de una institución, la clasificación y recuperación de documentos solo aceptan hosts explícitamente aprobados.</p>
  </details>;
}

export interface DraftProvider {
  id: string;
  label: string;
  configured: boolean;
  status: string;
  models: readonly { id: string; status: string }[];
}

export function SearchDraft({ providers, enabled, disabled, onApply }: {
  enabled: boolean;
  providers: readonly DraftProvider[];
  disabled: boolean;
  onApply: (query: string) => void;
}) {
  const [selection, setSelection] = useState('');
  const [topic, setTopic] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [suggestion, setSuggestion] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const choices = providers.filter(p => p.configured && ['available', 'configured'].includes(p.status))
    .flatMap(p => p.models.filter(m => ['available', 'configured'].includes(m.status)).map(m => ({
      provider: p.id, model: m.id, label: p.label + ' · ' + m.id, key: JSON.stringify([p.id, p.label, m.id]),
    })));
  const selected = choices.find(item => item.key === selection);
  const remote = selected && selected.provider !== 'ollama';
  const canSend = Boolean(selected) && !disabled && !busy && topic.trim().length >= 2 && (!remote || confirmed);

  useEffect(() => () => request.current?.abort(), []);
  function reset() {
    setConfirmed(false); setSuggestion(''); setError('');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !canSend) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); reset();
    try {
      const response = await fetch('/api/v1/assistant/chat', {
        method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          intent: 'web-search-draft', provider: selected.provider, model: selected.model,
          question: topic.trim(), ...(remote ? { publicDataConfirmed: true } : {}),
        }),
      });
      const { data, error } = await response.json();
      if (!response.ok || data?.provider !== selected.provider || data?.model !== selected.model ||
          typeof data.suggestion !== 'string' || !data.suggestion) {
        setError(error?.message || 'No se recibió una propuesta válida.');
      } else setSuggestion(data.suggestion);
    } catch {
      if (!controller.signal.aborted) setError('No se pudo preparar la consulta. Puedes escribirla manualmente.');
    } finally { setBusy(false); }
  }

  if (!enabled || !choices.length) return null;
  return <details className="assistant-model-details">
    <summary>Preparar una consulta con IA (opcional)</summary>
    <p className="section-footnote">Describe el tema con términos públicos. Podrás editar la propuesta antes de buscar.</p>
    <form onSubmit={submit}>
      <fieldset className="assistant-fields" disabled={disabled || busy}>
        <legend className="sr-only">Borrador de búsqueda</legend>
        <label className="field-label">Proveedor y modelo para el borrador
          <select value={selection} onChange={(event) => {
            reset(); setTopic(''); setSelection(event.currentTarget.value);
          }}>
            <option value="">Elige dónde preparar la consulta</option>
            {choices.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select>
        </label>
        {selected && <>
          <label className="field-label">Tema público
            <textarea value={topic} rows={2} maxLength={500} required onChange={(event) => {
              reset(); setTopic(event.currentTarget.value);
            }} />
          </label>
          {remote ? <ExternalSendPreview destination={selected.label} purpose="Proponer términos de búsqueda sin consultar Internet."
            text={topic} additionalData={selected.provider === 'openai'
              ? 'OpenAI recibe el tema y las instrucciones. La API se factura aparte de ChatGPT y aplica su política de conservación.'
              : 'El proveedor recibe el tema y las instrucciones de redacción. Puede aplicar tarifas y su política de conservación.'}
            localOnly="No se adjuntan el presupuesto, el chat, los campos fiscales ni las fuentes."
            caution="Evita identificadores, datos personales e importes privados.">
            <label className="field-label inline-field"><input type="checkbox" checked={confirmed}
              onChange={(event) => setConfirmed(event.currentTarget.checked)} />
              Confirmo que el tema es público y autorizo este envío para preparar el borrador.
            </label>
          </ExternalSendPreview> : <p className="section-footnote">Ollama prepara el borrador en local.</p>}
          <button type="submit" className="button secondary" disabled={!canSend}>
            {busy ? 'Preparando…' : 'Proponer consulta'}
          </button>
          {error && <p role="alert" className="form-alert error">{error}</p>}
          {suggestion && <>
            <p role="status" className="external-send-preview__text">Propuesta de {selected.label} · {suggestion}</p>
            <button type="button" className="button secondary" onClick={() => { onApply(suggestion); reset(); }}>
              Usar propuesta sin buscar
            </button>
          </>}
        </>}
      </fieldset>
    </form>
  </details>;
}
