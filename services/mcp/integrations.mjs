import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Registry } from './external.ts';

const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
const {signal} = controller;
function show(value) {
 // Keep remote control characters and bidi overrides out of the terminal.
 console.log(JSON.stringify(value, null, 2).replace(/[^\x20-\x7e\n]/g,
  character => '\\u' + character.charCodeAt(0).toString(16).padStart(4,'0')));
}
/** @param {Registry} registry */
async function call(registry, alias, name) {
 if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error();
 const ui = createInterface({input:process.stdin,output:process.stdout});
 ui.once('SIGINT', () => controller.abort());
 try {
  const profile = registry.get(alias);
  const tool = profile.tools.find(candidate => candidate.name === name);
  if (!profile.enabled || !profile.grants.includes(name)) throw Error();
  show({alias,url:profile.url,untrusted:tool});
  const input = await ui.question('Solo datos públicos, sin información personal ni financiera. Argumentos JSON: ', {signal});
  if (Buffer.byteLength(input) > 4096) throw Error();
  const result = await registry.run(alias,signal,{
   name,args:JSON.parse(input),
   approve: async preview => {
    console.log('Revisa el destino y los datos. El servidor controla la descripción y puede registrar o usar lo recibido.');
    show(preview);
    return await ui.question('Para autorizar esta llamada escribe ENVIAR: ', {signal}) === 'ENVIAR';
   }
  });
  show(result);
 } finally { ui.close(); }
}

/** @param {Registry} registry */
async function manage(registry) {
 const [, , action, alias = '', value = ''] = process.argv;
 switch (action) {
  case 'list':
   for (const id of registry.list()) show({alias:id, ...registry.get(id)});
   return;
  case 'audit': show(registry.audit()); return;
  case 'register': registry.register(alias,value); break;
  case 'test':
   await registry.run(alias, signal, undefined, undefined, async preview => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
    console.log('La prueba contacta al servidor y usa una credencial Bearer, aunque el perfil esté deshabilitado.');
    show(preview);
    const ui = createInterface({input:process.stdin, output:process.stdout});
    ui.once('SIGINT', () => controller.abort());
    try { return await ui.question('Para autorizar esta prueba escribe PROBAR: ', {signal}) === 'PROBAR'; }
    finally { ui.close(); }
   });
   break;
  case 'call': await call(registry,alias,value); return;
  case 'remove': registry.change(alias,action); return;
  case 'enable': case 'disable': case 'rotate': case 'anonymous': case 'grant': case 'revoke':
   registry.change(alias,action,value);
   break;
  default:
   console.log('register ALIAS URL | list | test/enable/disable/rotate/anonymous/remove ALIAS | grant/revoke/call ALIAS TOOL | audit');
   return;
 }
 show({alias,...registry.get(alias)});
}
try {
 const dir = join(homedir(),'.personal-budget','external-mcp');
 mkdirSync(dir,{recursive:true, mode:0o700});
 const registry = new Registry(join(dir,'registry.sqlite'));
 try { await manage(registry); }
 finally { registry.close(); }
} catch {
 console.error('Operación MCP cancelada o fallida. Comprueba destino, credencial, permisos, límites y esquema.');
 process.exitCode = 1;
}
