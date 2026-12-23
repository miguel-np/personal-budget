import { parseFields } from './field-permissions.mjs';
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
const warning = 'El cliente puede reenviar datos financieros a su modelo o proveedor. El proveedor posterior puede ser desconocido. Los permisos duran hasta reconfigurar o revocar con mcp:clients -- revoke ALIAS. Los datos ya entregados no se recuperan.';
function validAlias(client) {
 return typeof client === 'string' && /^[a-z][a-z0-9_-]{0,39}$/u.test(client) && client.trim() === client;
}
function pathFor(client) {
 if (!validAlias(client)) throw Error();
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
function configure(client, selection, rawFields) {
 const permissions = parseMcpAllowedTools(selection, names);
 if (!permissions.valid) throw Error();
 const generation = randomUUID();
 save(client, { generation, permissions: permissions.allowedTools, fields: parseFields(rawFields, permissions.allowedTools) });
 console.log(warning);
 console.log('Permisos de lectura:', permissions.allowedTools);
 console.log(JSON.stringify({ command: process.execPath, args: [process.argv[1], 'serve', client, generation] }, null, 2));
}
async function preview(selection, rawFields) {
 const permissions = parseMcpAllowedTools(selection, names);
 if (!permissions.valid) throw Error();
 const allowedTools = permissions.allowedTools;
 const fields = parseFields(rawFields, allowedTools);
 const handler = createMcpHandler({ allowedTools, fields });
 const response = await handler({ jsonrpc:'2.0', method:'prompts/list', id:1 });
 const result = /** @type {{result:{prompts:{name:string}[]}}} */ (response);
 console.log(warning);
 console.log('Herramientas que podrá usar el cliente:');
 for (const tool of tools.filter(item => allowedTools.includes(item.name))) {
  console.log(tool.name, tool.description);
  if (fields[tool.name]) console.log("Solo estos campos y metadatos de paginación", fields[tool.name]);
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
  await preview(selection, undefined);
  if (await ui.question('3. ¿Reemplazar permisos y desconectar sesiones anteriores? Escribe SI: ') !== 'SI') return;
  configure(client, selection, undefined);
  console.log('4. Copia command y args en tu cliente stdio. Inicia la API local y comprueba tools/list.');
 } finally { ui.close(); }
}

function serve(client, generation) {
 const profile = read(client);
 if (!generation || generation !== profile.generation || !Array.isArray(profile.permissions)) throw Error();
 const permissions = parseMcpAllowedTools(profile.permissions.join(','), names);
 if (!permissions.valid) throw Error();
 const handle = createMcpHandler({ allowedTools: permissions.allowedTools, fields: profile.fields });
 const active = () => {
  try { return read(client).generation === generation; }
  catch { return false; }
 };
 const activity = join(directory, client + '.activity');
 let last = {};
 let initialized = false;
 let initializationReplied = false;
 function record(seen = Date.now()) {
  writeFileSync(activity, JSON.stringify({ generation, seen, initialized, ...last }), { mode: 0o600 });
 }
 function observeInitialization(message, response) {
  if (initialized || message?.jsonrpc !== '2.0') return;
  if (message.method === 'initialize' && (typeof message.id === 'string' || Number.isFinite(message.id)) &&
      typeof response?.result?.protocolVersion === 'string') initializationReplied = true;
  if (initializationReplied && message.method === 'notifications/initialized' && message.id === undefined && response === null) {
   initialized = true;
   record();
  }
 }
 const input = startMcpStdio({ handler: async message => {
  if (!active()) process.exit(0);
  const response = await handle(message);
  if (!active()) process.exit(0);
  observeInitialization(message, response);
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
  if (active()) record(0);
 });
}

function sessionStatus(activity) {
 const age = Date.now() - activity.seen;
 if (age < 0 || !Number.isFinite(age) || age >= 3000) return 'desconectado';
 return activity.initialized === true ? 'proceso reciente; inicialización MCP observada'
  : 'proceso reciente; inicialización MCP sin confirmar';
}

function statusProfile(client) {
 try {
  const profile = read(client);
  if (!profile || !Array.isArray(profile.permissions) || !profile.permissions.every(name => typeof name === 'string')) return null;
  if (!Object.hasOwn(profile, 'generation')) return profile.permissions.length === 0 ? { permissions: [] } : null;
  if (typeof profile.generation !== 'string' || !profile.generation) return null;
  const permissions = parseMcpAllowedTools(profile.permissions.join(','), names);
  return permissions.valid ? { generation: profile.generation, permissions: permissions.allowedTools, fields: parseFields(profile.fields, permissions.allowedTools) } : null;
 } catch {
  return null;
 }
}

function status() {
 console.log('Configuración local válida:', baseValid && timeoutValid);
 for (const file of readdirSync(directory).filter(name => name.endsWith('.json'))) {
  const client = file.slice(0, -5);
  const profile = statusProfile(client);
  if (!profile) {
   console.log(validAlias(client) ? client + ': perfil no válido o ilegible.' : 'Perfil con alias no válido.');
   process.exitCode = 2;
   continue;
  }
  let activity;
  try { activity = JSON.parse(readFileSync(join(directory, client + '.activity'), 'utf8')); }
  catch { /* No session yet. */ }
  console.log(client, profile.generation ? profile.permissions : 'revocado');
  if (profile.generation && Object.keys(profile.fields).length) console.log('Campos', profile.fields);
  if (activity && activity.generation === profile.generation) {
   console.log(sessionStatus(activity),
    activity.at ?? '', activity.tool ?? '', activity.result ?? '');
  } else console.log('desconectado');
 }
}
try {
 mkdirSync(directory, { recursive: true, mode: 0o700 });
 const [, , action, client, value] = process.argv;
 switch (action) {
  case 'setup': await wizard(); break;
  case 'preview': await preview(client, value); break;
  case 'catalog': catalog(); break;
  case 'configure': await preview(value, process.argv[5]); configure(client, value, process.argv[5]); break;
  case 'serve': serve(client, value); break;
  case 'revoke': save(client, { permissions: [] }); break;
  case 'status': status(); break;
  default: console.log('setup | catalog | preview [lista] | configure ALIAS [lista] | status | revoke ALIAS');
 }
} catch {
 console.error('Comprueba alias, permisos, configuración o revocación del cliente MCP.');
 process.exitCode = 2;
}
