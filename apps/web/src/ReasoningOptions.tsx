import { useEffect, useRef, useState } from 'react';

export const reasoningLabels = { low: 'Bajo', medium: 'Medio', high: 'Alto' } as const;
interface Level { effort: keyof typeof reasoningLabels; expiresAt: number }
export interface ReasoningChoice extends Level { model: string }

export function ReasoningOptions({ ready, model, choice, onChange }: {
  ready: boolean;
  model: string;
  choice: ReasoningChoice | null;
  onChange: (choice: ReasoningChoice | null) => void;
}) {
  const [levels, setLevels] = useState<Level[]>([]);
  const [candidate, setCandidate] = useState<Level['effort']>('low');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!levels.length) return;
    const wait = Math.max(0, Math.min(...levels.map(item => item.expiresAt)) - Date.now());
    const timer = setTimeout(() => {
      const now = Date.now();
      setLevels(items => items.filter(item => item.expiresAt > now));
      if (choice && choice.expiresAt <= now) {
        onChange(null);
        setNotice('Caducó la comprobación del nivel elegido. Revisa la vista previa antes de enviar.');
      }
    }, wait);
    return () => clearTimeout(timer);
  }, [levels, choice, onChange]);

  async function check() {
    if (controller.current) return;
    onChange(null);
    setBusy(true);
    setNotice('Comprobando…');
    const request = new AbortController();
    controller.current = request;
    try {
      const response = await fetch('/api/v1/assistant/check-effort', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: request.signal,
        body: JSON.stringify({ provider: 'openai', model, effort: candidate, confirmed: true }),
      });
      if (response.status === 429 && !request.signal.aborted) {
        setNotice('Se alcanzó el límite de consultas. Espera antes de volver a comprobar el nivel.');
        return;
      }
      if (!response.ok) throw new Error();
      const payload = await response.json() as { levels: Level[] };
      if (request.signal.aborted) return;
      const verified = payload.levels.filter(item => Object.hasOwn(reasoningLabels, item.effort) && item.expiresAt > Date.now());
      setLevels(verified);
      setNotice(verified.some(item => item.effort === candidate)
        ? 'Nivel comprobado. Puedes elegirlo durante una hora.'
        : 'No se pudo verificar el nivel de esfuerzo.');
    } catch {
      if (!request.signal.aborted) {
        setNotice('No se pudo verificar el nivel de esfuerzo.');
        setLevels([]);
      }
    } finally {
      if (controller.current === request) {
        controller.current = null;
        if (!request.signal.aborted) setBusy(false);
      }
    }
  }

  if (!ready) return null;
  return <details className="assistant-model-details">
    <summary>Esfuerzo de razonamiento de OpenAI</summary>
    <label className="field-label">Nivel que quieres probar
      <select value={candidate} disabled={busy} onChange={event => {
        const value = event.currentTarget.value;
        if (value === 'low' || value === 'medium' || value === 'high') setCandidate(value);
      }}>
        <option value="low">Bajo</option><option value="medium">Medio</option><option value="high">Alto</option>
      </select>
    </label>
    <div className="external-send-preview">
      <p>Destino: OpenAI (api.openai.com/v1/responses). Modelo: {model}. Nivel: {reasoningLabels[candidate]} ({candidate}).</p>
      <p>Texto: «Synthetic capability check». Instrucción: «Reply with OK.». Máximo: 512 tokens de salida.</p>
      <p>Puede generar coste. No incluye tu pregunta ni datos del presupuesto.</p>
      <button className="button" type="button" disabled={busy} onClick={() => void check()}>Enviar prueba sintética a OpenAI</button>
    </div>
    <p role="status">{notice}</p>
    <label className="field-label">Esfuerzo para la pregunta pública
      <select value={choice?.effort ?? ''} disabled={busy} onChange={event => {
        const next = levels.find(item => item.effort === event.currentTarget.value && item.expiresAt > Date.now());
        onChange(next ? { ...next, model } : null);
      }}>
        <option value="">Automático (omitir parámetro)</option>
        {levels.map(item => <option key={item.effort} value={item.effort}>{reasoningLabels[item.effort]}</option>)}
      </select>
    </label>
  </details>;
}
