import { projectFields, parseFields } from './field-permissions.mjs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { tools, MAX_CALLS, MAX_OUTPUT, exact, period, monthRange } from './tool-definitions.mjs';
import { invoke } from './tool-executors.mjs';
import { baseValid, timeoutValid, parseMcpAllowedTools } from './runtime-config.mjs';

const VERSION = '2024-11-05';
const MAX_LINE = 8192;
const configuredPermissions = parseMcpAllowedTools(
 process.env.PERSONAL_BUDGET_MCP_ALLOWED_TOOLS,
 tools.map((tool) => tool.name),
);

const prompts = [
 {name:'monthly_financial_review',title:'Monthly financial review',description:'Review an explicit period against the previous period using deterministic summaries and findings.',arguments:[{name:'startDate',description:'Current period start, YYYY-MM-DD.',required:true},{name:'endDate',description:'Current period end, YYYY-MM-DD.',required:true},{name:'previousStartDate',description:'Previous comparison period start, YYYY-MM-DD.',required:true},{name:'previousEndDate',description:'Previous comparison period end, YYYY-MM-DD.',required:true}]},
 {name:'budget_coaching',title:'Budget coaching',description:'Review monthly budget alerts and evidence-backed improvement proposals; simulate rather than apply changes.',arguments:[{name:'month',description:'Budget month, YYYY-MM. Defaults to the application current month.',required:false},{name:'periodMonths',description:'Historical baseline: 3, 6 or 12 months. Defaults to 6.',required:false}]},
 {name:'cash_flow_review',title:'Cash-flow review',description:'Review the local 7/30/90-day cash-flow estimate and distinguish confirmed events from candidates.',arguments:[{name:'horizonDays',description:'Projection horizon: 7, 30 or 90 days. Defaults to 30.',required:false}]},
 {name:'recurring_payment_audit',title:'Recurring-payment audit',description:'Inspect historical recurring-payment candidates without treating them as confirmed subscriptions.',arguments:[{name:'startDate',description:'Historical period start, YYYY-MM-DD.',required:true},{name:'endDate',description:'Historical period end, YYYY-MM-DD.',required:true}]},
 {name:'wealth_review',title:'Net-worth review',description:'Review net-worth totals together with completeness and valuation coverage.',arguments:[]},
];

const promptToolRequirements = new Map([
 ['monthly_financial_review', ['compare_periods', 'get_spending_by_category', 'get_financial_findings']],
 ['budget_coaching', ['get_budget_alerts', 'get_budget_improvement_context', 'simulate_budget_change']],
 ['cash_flow_review', ['project_cash_flow']],
 ['recurring_payment_audit', ['get_recurring_candidates']],
 ['wealth_review', ['get_net_worth_summary']],
]);

/**
 * Prompts without a declared, non-empty tool dependency list are denied.
 * This keeps new prompts from becoming available through an empty-list fallback.
 * @param {readonly { name: string }[]} candidates
 * @param {Map<string, readonly string[]>} requirements
 * @param {ReadonlySet<string>} allowedToolNames
 */
export function filterAuthorizedPrompts(candidates, requirements, allowedToolNames) {
 return candidates.filter((prompt) => {
  const requiredTools = requirements.get(prompt.name);
  return requiredTools !== undefined &&
   requiredTools.length > 0 &&
   requiredTools.every((name) => allowedToolNames.has(name));
 });
}

function parsePrompt(name,args) {
 if(name==='monthly_financial_review'){exact(args,['startDate','endDate','previousStartDate','previousEndDate']);period(args.startDate,args.endDate);period(args.previousStartDate,args.previousEndDate);return args;}
 if(name==='budget_coaching'){exact(args,['month','periodMonths']);if(args.month!==undefined)monthRange(args.month);if(args.periodMonths!==undefined&&![3,6,12].includes(args.periodMonths))throw Error('periodMonths must be 3, 6 or 12.');return {...args,periodMonths:args.periodMonths??6};}
 if(name==='cash_flow_review'){exact(args,['horizonDays']);if(args.horizonDays!==undefined&&![7,30,90].includes(args.horizonDays))throw Error('horizonDays must be 7, 30 or 90.');return {horizonDays:args.horizonDays??30};}
 if(name==='recurring_payment_audit'){exact(args,['startDate','endDate']);period(args.startDate,args.endDate);return args;}
 if(name==='wealth_review'){exact(args,[]);return {};}
 throw Error('Unknown prompt.');
}
function promptText(name,args) {
 if(name==='monthly_financial_review')return 'Revisa el periodo '+args.startDate+' a '+args.endDate+' y compáralo con '+args.previousStartDate+' a '+args.previousEndDate+'. Usa compare_periods, get_spending_by_category y get_financial_findings. No inventes ni recalcules importes; separa hechos observados, estimaciones, candidatos, advertencias y hasta tres acciones sugeridas. No modifiques datos ni atribuyas causas no medidas.';
 if(name==='budget_coaching')return 'Revisa el presupuesto del mes '+(args.month??'(mes actual de la aplicación)')+' y la ventana histórica de '+args.periodMonths+' meses. Consulta get_budget_alerts y get_budget_improvement_context. Explica evidencia, clasificación, supuestos y advertencias. Puedes usar simulate_budget_change para escenarios hipotéticos no persistentes. No recomiendes recortar categorías esenciales/protegidas por defecto y no guardes preferencias, escenarios ni decisiones.';
 if(name==='cash_flow_review')return 'Revisa la proyección de caja a '+args.horizonDays+' días con project_cash_flow. Separa movimientos registrados, compromisos, recurrencias confirmadas y candidatos; estos últimos solo se incluyen si el usuario los selecciona expresamente. Destaca fechas de déficit/reserva solo cuando existan. El saldo es estimado, no saldo bancario disponible garantizado. No crees ni modifiques pagos o compromisos.';
 if(name==='recurring_payment_audit')return 'Audita patrones potencialmente recurrentes entre '+args.startDate+' y '+args.endDate+' usando get_recurring_candidates. Agrupa por beneficiario, frecuencia, variabilidad y fechas. Distingue candidatos de suscripciones confirmadas. No asumas que habrá un cargo futuro ni recomiendes cancelar sin verificación manual. No edites movimientos ni compromisos.';
 return 'Revisa el patrimonio con get_net_worth_summary. Si el estado es incomplete o netWorthMinor es null, explica la cobertura faltante y no fabriques un total alternativo. Distingue las cuentas del presupuesto de los activos y pasivos externos. No infieras rentabilidad, valor de mercado ni recomendaciones de inversión; no modifiques activos, valoraciones ni clasificaciones.';
}

function error(id, code, message) {
 return { jsonrpc: '2.0', id, error: { code, message } };
}

async function promptResponse(id, params, availablePromptNames) {
 const name = params?.name;
 const prompt = prompts.find((candidate) => candidate.name === name);
 if (!prompt || !availablePromptNames.has(name)) return error(id ?? null, -32602, 'Unknown or unauthorized prompt.');
 try {
  const args = parsePrompt(name, params?.arguments ?? {});
  return {
   jsonrpc: '2.0',
   id,
   result: {
    description: prompt.description,
    messages: [{ role: 'user', content: { type: 'text', text: promptText(name, args) } }]
   }
  };
 } catch (cause) {
  const message = cause instanceof Error && /invalid|must |unsupported|period|date|limit|unknown/i.test(cause.message)
   ? cause.message
   : 'Invalid prompt arguments.';
  return error(id ?? null, -32602, message);
 }
}

async function toolCallResponse(id, params, incrementCalls, allowedToolNames, fields) {
 if (incrementCalls() > MAX_CALLS) {
  return {
   jsonrpc: '2.0',
   id,
   result: { isError: true, content: [{ type: 'text', text: 'Session tool-call limit reached.' }] }
  };
 }
 const name = params?.name;
 if (!tools.some((candidate) => candidate.name === name)) {
  return {
   jsonrpc: '2.0',
   id,
   result: { isError: true, content: [{ type: 'text', text: 'Unknown tool; no action was taken.' }] }
  };
 }
 if (!allowedToolNames.has(name)) {
  return {
   jsonrpc: '2.0',
   id,
   result: { isError: true, content: [{ type: 'text', text: 'Tool is not authorized by local configuration; no data was shared.' }] }
  };
 }
 try {
  const data = projectFields(await invoke(name, params?.arguments ?? {}), fields[name]);
  const serialized = JSON.stringify(data);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_OUTPUT) throw Error('Tool response exceeds size limit.');
  return {
   jsonrpc: '2.0',
   id,
   result: { isError: false, structuredContent: data, content: [{ type: 'text', text: serialized }] }
  };
 } catch (cause) {
  const message = cause instanceof Error && /invalid|must |found|unsupported|unknown|limit|period|date|category|year|month|size/i.test(cause.message)
   ? cause.message
   : 'Local finance tool failed.';
  return { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: message }] } };
 }
}

/** @param {{ allowedTools?: readonly string[], fields?: Record<string, string[]> }} [options] */
export function createMcpHandler({ allowedTools = [], fields: grants } = {}) {
 const fields = parseFields(grants, allowedTools);
 let calls = 0;
 const allowedToolNames = new Set(allowedTools);
 const availableTools = tools.filter((tool) => allowedToolNames.has(tool.name)).map(tool => fields[tool.name]
  ? { ...tool, description: 'Solo campos autorizados y metadatos de paginación — ' + fields[tool.name].join(', ') }
  : tool);
 const availablePrompts = filterAuthorizedPrompts(prompts, promptToolRequirements, allowedToolNames);
 const availablePromptNames = new Set(availablePrompts.map((prompt) => prompt.name));
 /** @type {Map<string, (id: unknown, params?: any) => unknown>} */
 const methods = new Map(/** @type {any} */ ([
  ['initialize', (id) => ({
   jsonrpc: '2.0',
   id,
   result: {
    protocolVersion: VERSION,
    capabilities: { tools: {}, prompts: {} },
    serverInfo: { name: 'personal-budget-readonly', version: '0.3.0' }
   }
  })],
  ['ping', (id) => ({ jsonrpc: '2.0', id, result: {} })],
  ['tools/list', (id) => ({ jsonrpc: '2.0', id, result: { tools: availableTools } })],
  ['prompts/list', (id) => ({ jsonrpc: '2.0', id, result: { prompts: availablePrompts } })],
  ['prompts/get', (id, params) => promptResponse(id, params, availablePromptNames)],
  ['tools/call', (id, params) => toolCallResponse(id, params, () => ++calls, allowedToolNames, fields)]
 ]));

 return async function handle(message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
   return error(message?.id ?? null, -32600, 'Invalid Request');
  }
  const id = message.id;
  if (id === undefined && message.method.startsWith('notifications/')) return null;
  const method = methods.get(message.method);
  if (!method) return error(id ?? null, -32601, 'Method not found');
  return method(id, message.params);
 };
}

/**
 * @param {object} [options]
 * @param {NodeJS.ReadStream} [options.inputStream]
 * @param {NodeJS.WriteStream} [options.outputStream]
 * @param {NodeJS.WriteStream} [options.errorStream]
 * @param {(message: any) => Promise<any> | any} [options.handler]
 */
export function startMcpStdio({
 inputStream = process.stdin,
 outputStream = process.stdout,
 errorStream = process.stderr,
 handler
} = {}) {
 if (!timeoutValid) {
  errorStream.write('PERSONAL_BUDGET_MCP_API_TIMEOUT_MS must be an integer from 100 to 30000.\n');
  process.exitCode = 2;
  return null;
 }
 if (!baseValid) {
  errorStream.write('MCP API URL must use loopback.\n');
  process.exitCode = 2;
  return null;
 }
 if (handler == null && !configuredPermissions.valid) {
  errorStream.write('PERSONAL_BUDGET_MCP_ALLOWED_TOOLS contains an unknown, duplicate or invalid tool name.\n');
  process.exitCode = 2;
  return null;
 }
 const activeHandler = handler ?? createMcpHandler({ allowedTools: configuredPermissions.allowedTools });
 const input = createInterface({ input: inputStream, crlfDelay: Infinity });
 input.on('line', async line => {
  if (line.length > MAX_LINE) {
   outputStream.write(JSON.stringify(error(null, -32600, 'Request too large.')) + '\n');
   return;
  }
  let message;
  try { message = JSON.parse(line); }
  catch {
   outputStream.write(JSON.stringify(error(null, -32700, 'Parse error')) + '\n');
   return;
  }
  const result = await activeHandler(message).catch(() => error(message?.id ?? null, -32603, 'Internal error'));
  if (result) outputStream.write(JSON.stringify(result) + '\n');
 });
 return input;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 const input = startMcpStdio();
 if (input === null) process.exit(process.exitCode ?? 2);
}
