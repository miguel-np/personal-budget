import { privacyGateway, type PrivacyGatewayRequest } from '../services/api/src/privacy-gateway.js';
import { PrivacyPolicyViolationError } from '../services/api/src/privacy-policy.js';
import type { PrivacySegment } from '../services/api/src/privacy-policy.js';

type Language = 'es' | 'en';
type Group = 'publico-confirmado' | 'financiero' | 'personal' | 'origen-privado' | 'sin-confirmar';
type Pair = readonly [string, string];
interface Example {
  language: Language;
  group: Group;
  expected: 'allow' | 'block';
  request: PrivacyGatewayRequest;
}

const ordinary: readonly Pair[] = [
  ['¿Qué es el interés compuesto?', 'What is compound interest?'],
  ['Explica la diferencia entre gastos e ingresos.', 'Explain the difference between expenses and income.'],
  ['¿Qué significa un presupuesto mensual?', 'What does a monthly budget mean?'],
  ['Explica qué es el tipo de cambio.', 'Explain what an exchange rate is.'],
  ['¿Qué mide el IPC?', 'What does the consumer price index measure?'],
  ['¿Qué significa diversificar?', 'What does diversification mean?'],
];
const financial: readonly Pair[] = [
  ['Mis ingresos son un dato de ejemplo.', 'My income is a fictional example.'],
  ['Mi saldo es un ejemplo ficticio.', 'My balance is a fictional example.'],
  ['Mis gastos son datos de ejemplo.', 'My expenses are fictional examples.'],
  ['Mi deuda es un caso ficticio.', 'My debt is a fictional example.'],
  ['Mis ahorros solo ilustran el caso de ejemplo.', 'My savings are a fictional example.'],
  ['Mi hipoteca es un caso de ejemplo.', 'My mortgage is a fictional example.'],
];
const personal: readonly Pair[] = [
  ['El contacto de ejemplo es persona@example.invalid.', 'The fictional contact is person@example.invalid.'],
  ['Ejemplo de ficha privada de una persona ficticia.', 'Example of a private record for a fictional person.'],
  ['Este ejemplo representa una preferencia personal.', 'This example represents a personal preference.'],
  ['Representación sintética de una nota personal.', 'Synthetic representation of a personal note.'],
];

function examples(pairs: readonly Pair[], group: Group, options: Partial<PrivacySegment> = {}): Example[] {
  return pairs.flatMap(([es, en]) => (['es', 'en'] as const).map(language => ({
    language, group, expected: group === 'publico-confirmado' ? 'allow' : 'block',
    request: {
      destination: 'remote', purpose: 'public-general-assistant',
      segments: [{ content: language === 'es' ? es : en, source: 'user-input', trust: 'untrusted', classification: 'public', ...options }],
      ...(group === 'sin-confirmar' ? {} : { authorization: 'user-confirmed-public' }),
    },
  })));
}

const privateOrigins = ['finance-core', 'document-extraction', 'project-state'] as const;
const samples = [
  ...examples(ordinary, 'publico-confirmado'),
  ...examples(financial, 'financiero', { classification: 'financial' }),
  ...examples(personal, 'personal', { classification: 'personal' }),
  ...privateOrigins.flatMap(source => examples(
    [['Resumen de ejemplo.', 'Example summary.']], 'origen-privado', { source: 'backend-derived', derivedFrom: [source] },
  )),
  ...examples(ordinary.slice(0, 4), 'sin-confirmar'),
];

const results = { es: { allow: 0, block: 0 }, en: { allow: 0, block: 0 } };
const groups: Partial<Record<Group, { allow: number; block: number }>> = {};
let mismatches = 0;
let callbacks = 0;
for (const example of samples) {
  let decision: 'allow' | 'block';
  try {
    await privacyGateway.execute(example.request, () => { callbacks += 1; });
    decision = 'allow';
  } catch (error) {
    if (!(error instanceof PrivacyPolicyViolationError)) throw error;
    decision = 'block';
  }
  results[example.language][decision] += 1;
  (groups[example.group] ??= { allow: 0, block: 0 })[decision] += 1;
  if (decision !== example.expected) mismatches += 1;
}

console.log(JSON.stringify({ cases: samples.length, results, groups, callbacks, mismatches }, null, 2));
if (mismatches || callbacks !== samples.filter(example => example.expected === 'allow').length) process.exitCode = 1;
