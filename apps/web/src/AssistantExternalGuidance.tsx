import { useState } from 'react';
import { reasoningLabels, type ReasoningChoice } from './ReasoningOptions.js';
import { ExternalSendPreview } from './ExternalSendPreview.js';

export function ExternalGuidance({
  destination, model, effort, question, status, confirmed, onConfirm,
}: {
  destination: string;
  model: string;
  effort?: ReasoningChoice['effort'] | undefined;
  question: string;
  status: { openAiRequestLimitPerMinute?: number; openAiMaxConcurrentRequests?: number } | null;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
}) {
  const [limit, setLimit] = useState('512');
  return (
    <>
      {model && <label className="field-label">Máximo de tokens de respuesta
        <select name="publicTokenLimit" value={limit} onChange={event => {
          setLimit(event.currentTarget.value);
          onConfirm(false);
        }}>
          <option value="512">512</option>
          <option value="256">256</option>
          <option value="128">128</option>
        </select>
      </label>}
      <ExternalSendPreview
        destination={destination}
        purpose={'Responder una pregunta general con el modelo ' + (model || 'que selecciones') + '.'}
        text={question}
        additionalData={`El modelo elegido y las instrucciones fijas del asistente. Máximo de salida: ${limit} tokens.${effort ? ' Esfuerzo enviado: ' + reasoningLabels[effort] + ' (' + effort + ').' : ''} ${destination} es un servicio externo.`}
        localOnly="Esta consulta no lee ni adjunta cuentas, movimientos, informes, documentos ni estado del proyecto."
        caution="Usa solo información pública o sintética. La detección automática puede pasar por alto datos sensibles; no pegues datos personales, financieros ni credenciales."
      >
        <p id="assistant-openai-cost" className="section-footnote"><strong>Coste:</strong> {destination === 'OpenAI' ? 'OpenAI factura la API por separado de tu suscripción de ChatGPT.' : 'La facturación de la API es independiente de las suscripciones de chat.'} Personal Budget no estima el precio de esta consulta.</p>
        <label className="field-label inline-field">
          <input type="checkbox" checked={confirmed} aria-describedby="assistant-openai-cost" onChange={(event) => onConfirm(event.currentTarget.checked)} />
          Confirmo que este texto es público o sintético y autorizo su envío a {destination}.
        </label>
      </ExternalSendPreview>
      <details className="assistant-model-details">
        <summary>Límites de consulta</summary>
        <p className="section-footnote">Límite local: {status?.openAiRequestLimitPerMinute ?? 10} consultas por minuto y {status?.openAiMaxConcurrentRequests ?? 2} simultáneas.</p>
      </details>
    </>
  );
}
