import type { ProviderId } from './assistant-provider-types.js';

const localIdeas = [
  '¿Cuánto ahorré en el periodo elegido?',
  '¿Qué categorías concentraron más gasto?',
] as const;
const publicIdeas = [
  '¿Qué es un fondo de emergencia?',
  '¿Cómo se organiza un presupuesto mensual?',
] as const;

function questionIdeas(provider: ProviderId | '', ready: boolean, question: string): readonly string[] {
  if (!provider || !ready || question.length !== 0) return [];
  return provider === 'ollama' ? localIdeas : publicIdeas;
}

export function AssistantQuestionIdeas({ provider, ready, question, onChoose }: {
  provider: ProviderId | '';
  ready: boolean;
  question: string;
  onChoose: (value: string) => void;
}) {
  const ideas = questionIdeas(provider, ready, question);
  if (!ideas.length) return null;
  return <details className="assistant-question-ideas">
    <summary>Ideas para empezar</summary>
    <p>Elige un ejemplo para editar la pregunta.</p>
    <div className="assistant-question-ideas-list">
      {ideas.map(idea => <button key={idea} type="button" className="button secondary" onClick={() => onChoose(idea)}>{idea}</button>)}
    </div>
  </details>;
}
