import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { tools } from './tool-definitions.mjs';
import { parseMcpAllowedTools, baseValid, timeoutValid } from './runtime-config.mjs';
import { createMcpHandler, startMcpStdio } from './server.mjs';

const directory = join(homedir(), '.personal-budget', 'mcp-clients');
const names = tools.map(tool => tool.name);
const warning = 'El cliente puede reenviar datos financieros a su modelo o proveedor. Usa solo clientes de confianza con procesamiento local.';
function pathFor(client) {
 if (!/^[a-z][a-z0-9_-]{0,39}$/.test(client ?? '')) throw Error();
 return join(directory, client + '.json');
}
function read(client) {
 return JSON.parse(readFileSync(pathFor(client), 'utf8'));
}
function save(client, profile) {
 const file = pathFor(client);
 const temp = file + '.' + randomUUID();
 writeFileSync(temp, JSON.stringify(profile), { mode: 0o600, flag: 'wx' });
 renameSync(temp, file);
}
function catalog() {
 console.log(warning);
 for (const tool of tools) console.log(tool.name, tool.description);
}
function configure(client, selection) {
 const permissions = parseMcpAllowedTools(selection, names);
 if (!permissions.valid) throw Error();
 const generation = randomUUID();
 save(client, { generation, permissions: permissions.allowedTools });
 console.log(warning);
 console.log('Permisos de lectura:', permissions.allowedTools);
 console.log(JSON.stringify({ command: process.execPath, args: [process.argv[1], 'serve', client, generation] }, null, 2));
}
async function preview(selection) {
 const permissions = parseMcpAllowedTools(selection, names);
 if (!permissions.valid) throw Error();
 const allowedTools = permissions.allowedTools;
 const handler = createMcpHandler({ allowedTools });
 const response = await handler({ jsonrpc:'2.0', method:'prompts/list', id:1 });
 const result = /** @type {{result:{prompts:{name:string}[]}}} */ (response);
 console.log(warning);
 console.log('Herramientas que podrá usar el cliente:');
 for (const tool of tools.filter(item => allowedTools.includes(item.name))) {
  console.log(tool.name, tool.description);
 }
 if (!allowedTools.length) console.log('Ninguna');
 console.log('Prompts disponibles:', result.result.prompts.map(item => item.name).join(', ') || 'ninguno');
}

async function wizard() {
 const ui = createInterface({ input: process.stdin, output: process.stdout });
 try {
  const client = await ui.question('1. Alias del cliente (minúsculas, sin espacios): ');
  pathFor(client);
  catalog();
  const selection = await ui.question('2. Nombres separados por comas (Intro para ninguno): ');
  await preview(selection);
  if (await ui.question('3. ¿Reemplazar permisos y desconectar sesiones anteriores? Escribe SI: ') !== 'SI') return;
  configure(client, selection);
  console.log('4. Copia command y args en tu cliente stdio. Inicia la API local y comprueba tools/list.');
 } finally { ui.close(); }
}

function serve(client, generation) {
 const profile = read(client);
 if (!generation || generation !== profile.generation || !Array.isArray(profile.permissions)) throw Error();
 const permissions = parseMcpAllowedTools(profile.permissions.join(','), names);
 if (!permissions.valid) throw Error();
 const handle = createMcpHandler({ allowedTools: permissions.allowedTools });
 const active = () => {
  try { return read(client).generation === generation; }
  catch { return false; }
 };
 const activity = join(directory, client + '.activity');
 let last = {};
 function record() {
  writeFileSync(activity, JSON.stringify({ generation, seen: Date.now(), ...last }), { mode: 0o600 });
 }
 const input = startMcpStdio({ handler: async message => {
  if (!active()) process.exit(0);
  const response = await handle(message);
  if (!active()) process.exit(0);
  if (message && typeof message === 'object' && 'method' in message && message.method === 'tools/call') {
   const name = (/** @type {{params?: {name?: string}}} */ (message)).params?.name ?? '';
   last = { at: new Date().toISOString(), tool: names.includes(name) ? name : 'desconocida',
    result: (/** @type {{result?: {isError?: boolean}}} */ (response))?.result?.isError === false ? 'ok' : 'error' };
   record();
  }
  return response;
 } });
 if (!input) return;
 record();
 const timer = setInterval(() => {
  if (!active()) process.exit(0);
  record();
 }, 1000);
 timer.unref();
 input.on('close', () => {
  clearInterval(timer);
  if (active()) writeFileSync(activity, JSON.stringify({ generation, seen: 0, ...last }), { mode: 0o600 });
 });
}

function status() {
 console.log('Configuración local válida:', baseValid && timeoutValid);
 for (const file of readdirSync(directory).filter(name => name.endsWith('.json'))) {
  const client = file.slice(0, -5);
  const profile = read(client);
  let activity;
  try { activity = JSON.parse(readFileSync(join(directory, client + '.activity'), 'utf8')); }
  catch { /* No session yet. */ }
  console.log(client, profile.generation ? profile.permissions : 'revocado');
  if (activity && activity.generation === profile.generation) {
   console.log(Date.now() - activity.seen < 3000 ? 'conectado' : 'desconectado',
    activity.at ?? '', activity.tool ?? '', activity.result ?? '');
  } else console.log('desconectado');
 }
}
try {
 mkdirSync(directory, { recursive: true, mode: 0o700 });
 const [, , action, client, value] = process.argv;
 switch (action) {
  case 'setup': await wizard(); break;
  case 'preview': await preview(client); break;
  case 'catalog': catalog(); break;
  case 'configure': configure(client, value); break;
  case 'serve': serve(client, value); break;
  case 'revoke': save(client, { permissions: [] }); break;
  case 'status': status(); break;
  default: console.log('setup | catalog | preview [lista] | configure ALIAS [lista] | status | revoke ALIAS');
 }
} catch {
 console.error('Comprueba alias, permisos, configuración o revocación del cliente MCP.');
 process.exitCode = 2;
}
