import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { connect, endpoint, type Send } from './external-transport.ts';

function record(value: unknown): Record<string, unknown> {
 if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Object');
 return value as Record<string, unknown>;
}
function only(object: object, names: string[]) {
 if (Object.keys(object).some(key => !names.includes(key))) throw Error('Unsupported schema');
}
function identifier(value: unknown): asserts value is string {
 if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(value)) throw Error('Name');
}
function field(raw: unknown, value: unknown, present: boolean) {
 const schema = record(raw);
 only(schema, ['type','description','enum']);
 if (!['string','integer','boolean','number'].includes(String(schema.type))) throw Error('Type');
 if (schema.enum !== undefined && !Array.isArray(schema.enum)) throw Error('Enum');
 if (!present) return;
 if (schema.type === 'integer' ? !Number.isSafeInteger(value) : typeof value !== schema.type) throw Error('Type');
 if (typeof value === 'string' && value.length > 256) throw Error('Length');
 if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Number');
 if (Array.isArray(schema.enum) && !schema.enum.includes(value)) throw Error('Enum');
}
export function validate(raw: unknown, args?: unknown) {
 const schema = record(raw);
 only(schema, ['type','properties','required','additionalProperties','description']);
 if (schema.type !== 'object' || (schema.additionalProperties ?? false) !== false) throw Error('Schema');
 const properties = record(schema.properties);
 const required = schema.required ?? [];
 if (!Array.isArray(required) || required.some(key => typeof key !== 'string' || !Object.hasOwn(properties,key))) throw Error('Required');
 const values = args === undefined ? {} : record(args);
 only(values, Object.keys(properties));
 for (const [key, spec] of Object.entries(properties)) {
  identifier(key);
  const present = Object.hasOwn(values,key);
  if (args !== undefined && required.includes(key) && !present) throw Error('Missing');
  field(spec, values[key], present);
 }
}
function inspect(raw: unknown) {
 const tool = record(raw);
 identifier(tool.name);
 let supported = false;
 try {
  validate(tool.inputSchema);
  const annotations = record(tool.annotations);
  supported = annotations.readOnlyHint === true && annotations.destructiveHint !== true;
 } catch { /* Display unsupported entries without granting them. */ }
 return { name:tool.name, description:tool.description, inputSchema:tool.inputSchema, supported,
  digest:createHash('sha256').update(JSON.stringify(tool)).digest('hex') };
}
type Tool = ReturnType<typeof inspect>;
export async function discover(send: Send) {
 const hello = record(await send('initialize', { protocolVersion:'2025-06-18', capabilities:{},
  clientInfo:{name:'personal-budget',version:'0.1.0'} }, 1));
 if (hello.protocolVersion !== '2025-06-18') throw Error('Protocol');
 record(record(hello.capabilities).tools);
 await send('notifications/initialized', {});
 const result = record(await send('tools/list', {}, 2));
 if (result.nextCursor !== undefined || !Array.isArray(result.tools) || result.tools.length > 50) throw Error('List');
 const tools = result.tools.map(inspect);
 if (new Set(tools.map(tool => tool.name)).size !== tools.length) throw Error('Duplicate');
 return tools;
}

type Profile = { revision:string, url:string, enabled:boolean, secret?:string, tools:Tool[], grants:string[] };
type DiscoveryApproval = (preview: { alias: string; url: string; operation: 'discover'; bearer: true }) => Promise<boolean>;
type ToolCall = {name:string, args:unknown, approve:(preview:object)=>Promise<boolean>};

async function approveOperation(alias: string, profile: Profile, tool: Tool | undefined,
 call: ToolCall | undefined, approveDiscovery: DiscoveryApproval | undefined) {
 if (call) {
  if (!profile.enabled || !tool?.supported || !profile.grants.includes(tool.name) || call.args === undefined) throw Error('Denied');
  validate(tool.inputSchema, call.args);
  if (!await call.approve({alias, url:profile.url, tool:tool.name, purpose:tool.description,
   publicArguments:structuredClone(call.args), bearer:!!profile.secret})) throw Error('Cancelled');
 } else if (profile.secret && !await approveDiscovery?.({alias, url:profile.url, operation:'discover', bearer:true})) {
  throw Error('Cancelled');
 }
}
export class Registry {
 private db: DatabaseSync;
 constructor(path: string) {
  this.db = new DatabaseSync(path);
  this.db.exec(`
   CREATE TABLE IF NOT EXISTS profiles(alias TEXT PRIMARY KEY, config TEXT);
   CREATE TABLE IF NOT EXISTS events(at INTEGER, alias TEXT, action TEXT, tool TEXT);
   CREATE TABLE IF NOT EXISTS lease(id INTEGER PRIMARY KEY, owner TEXT, until INTEGER);
  `);
 }
 close() { this.db.close(); }
 audit() { return this.db.prepare('SELECT * FROM events ORDER BY rowid DESC LIMIT 100').all(); }
 private log(alias:string, action:string, tool = '') {
  this.db.prepare('INSERT INTO events VALUES(?,?,?,?)').run(Date.now(),alias,action,tool);
  this.db.exec('DELETE FROM events WHERE rowid <= (SELECT max(rowid)-500 FROM events)');
 }
 register(alias:string, url:string) {
  identifier(alias);
  endpoint(url);
  const profile:Profile = {revision:randomUUID(),url, enabled:false, tools:[], grants:[]};
  this.db.prepare('INSERT INTO profiles VALUES(?,?)').run(alias,JSON.stringify(profile));
  this.log(alias,'register');
 }
 list() { return this.db.prepare('SELECT alias FROM profiles').all().map(row => String(row.alias)); }
 get(alias:string): Profile {
  identifier(alias);
  const row = this.db.prepare('SELECT config FROM profiles WHERE alias=?').get(alias);
  if (!row) throw Error('Unknown');
  return JSON.parse(String(row.config));
 }
 private update(alias:string, before:string, profile:Profile) {
  profile.revision = randomUUID();
  if (!this.db.prepare('UPDATE profiles SET config=? WHERE alias=? AND config=?')
   .run(JSON.stringify(profile),alias,before).changes) throw Error('Changed');
 }
 change(alias:string, action:string, name='') {
  const profile = this.get(alias);
  const before = JSON.stringify(profile);
  switch (action) {
   case 'enable': profile.enabled = true; break;
   case 'disable': profile.enabled = false; profile.grants = []; break;
   case 'rotate': profile.secret = 'PB_MCP_' + randomUUID().replaceAll('-',''); profile.grants = []; break;
   case 'anonymous': delete profile.secret; profile.grants = []; break;
   case 'grant':
    if (!profile.enabled || !profile.tools.some(t => t.name === name && t.supported)) throw Error('Denied');
    profile.grants = [...new Set([...profile.grants, name])];
    break;
   case 'revoke': identifier(name); profile.grants = profile.grants.filter(n => n !== name); break;
   case 'remove':
    this.db.prepare('DELETE FROM profiles WHERE alias=?').run(alias);
    this.log(alias,action);
    return;
   default: throw Error('Action');
  }
  this.update(alias,before,profile);
  this.log(alias,action, action === 'grant' || action === 'revoke' ? name : '');
 }
 async run(alias:string, signal:AbortSignal, call?:ToolCall, transport = connect, approveDiscovery?: DiscoveryApproval) {
  const profile = this.get(alias);
  const before = JSON.stringify(profile);
  const owner = randomUUID();
  const current = () => {
   signal.throwIfAborted();
   if (JSON.stringify(this.get(alias)) !== before) throw Error('Revoked');
  };
  const tool = profile.tools.find(t => t.name === call?.name);
  try {
   current();
   if (call) {
    call = { name:call.name, args:structuredClone(call.args), approve:call.approve };
    if (call.args === undefined || Buffer.byteLength(JSON.stringify(call.args)) > 4096) throw Error('Size');
   }
   await approveOperation(alias, profile, tool, call, approveDiscovery);
   current();
   const token = profile.secret ? process.env[profile.secret] : undefined;
   if (profile.secret && (!token || token.length > 2048)) throw Error('Secret');
   if (!this.db.prepare(`INSERT INTO lease VALUES(1,?,?) ON CONFLICT(id)
    DO UPDATE SET owner=excluded.owner, until=excluded.until WHERE lease.until < ?`)
    .run(owner,Date.now()+15000,Date.now()).changes) throw Error('Busy');
   const timeout = AbortSignal.any([signal,AbortSignal.timeout(10000)]);
   const send = await transport(profile.url,token,timeout);
   const tools = await discover((...args) => { current(); return send(...args); });
   current();
   if (!call) {
    this.update(alias,before,{...profile,tools,grants:[]});
    this.log(alias,'test');
    return;
   }
   if (!tools.some(t => t.name === call?.name && t.supported && t.digest === tool?.digest)) {
    this.update(alias,before,{...profile,tools:[],grants:[],enabled:false});
    this.log(alias,'catalogue-changed',tool?.name);
    throw Error('Changed');
   }
   this.log(alias,'send',call.name);
   const result = record(await send('tools/call',{name:call.name,arguments:call.args},3));
   current();
   if (result.isError || !Array.isArray(result.content)) throw Error('Remote');
   this.log(alias,'success',call.name);
   return { untrusted:true, content:result.content };
  } catch {
   this.log(alias,'failed',tool?.name);
   throw Error('Integration failed');
  } finally {
   this.db.prepare('DELETE FROM lease WHERE owner=?').run(owner);
  }
 }
}
