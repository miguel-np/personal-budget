import { useEffect, useRef, useState } from 'react';

interface Level { effort: 'low' | 'medium' | 'high'; expiresAt: number }
const labels = { low: 'Bajo', medium: 'Medio', high: 'Alto' };

export function ReasoningOptions({ ready, model, revoke }: { ready: boolean; model: string; revoke: () => void }) {
  const [levels, setLevels] = useState<Level[]>([]);
  const [candidate, setCandidate] = useState('low');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function check() {
    revoke();
    setBusy(true);
    setNotice('Comprobando…');
    const request = new AbortController();
    controller.current = request;
    try {
      const response = await fetch('/api/v1/assistant/check-effort', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: request.signal,
        body: JSON.stringify({ provider: 'openai', model, effort: candidate, confirmed: true }),
      });
      if (!response.ok) throw new Error();
      const payload = await response.json() as { levels: Level[] };
      setLevels(payload.levels);
      setNotice('Comprobación completada. Los niveles verificados están disponibles durante una hora.');
    } catch {
      setNotice('No se pudo verificar el nivel de esfuerzo.');
      setLevels([]);
    } finally {
      setBusy(false);
    }
  }
  if (!ready) return null;
  return <details>
    <summary>Esfuerzo de razonamiento de OpenAI</summary>
    <p>La prueba envía «Synthetic capability check» y «Reply with OK.» a OpenAI con {model} y el nivel elegido. Puede generar coste. No incluye el borrador.</p>
    <label>Nivel que quieres probar
      <select value={candidate} disabled={busy} onChange={event => setCandidate(event.target.value)}>
        <option value="low">Bajo</option><option value="medium">Medio</option><option value="high">Alto</option>
      </select>
    </label>
    <button className="button" type="button" disabled={busy} onClick={() => void check()}>Enviar prueba sintética a OpenAI</button>
    <p role="status">{notice}</p>
    <label>Esfuerzo para la pregunta pública
      <select name="effort" onChange={revoke}>
        <option value="">Automático (omitir parámetro)</option>
        {levels.map(item => <option key={item.effort} value={item.effort}>{labels[item.effort]}</option>)}
      </select>
    </label>
  </details>;
}
