import { mkdtemp,mkdir,copyFile,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe,expect,it,vi } from 'vitest';
import { assertNoRuntimeEnvironmentOverrides,enrollment,readApprovedLocalConfig,resolveApprovedRuntimeForHost } from '../../../scripts/actual-runtime-preflight.js';
import { renderHardenedEnvironment } from '../../../scripts/setup-hardened-actual.js';
import { approvedOwnedChildEnvironment,approvedOwnedRuntimeEnvironment } from '../../../scripts/maintenance-approved-environment.js';
import { HARDENED_IMAGE,HARDENED_MARKER } from '../../../scripts/actual-runtime-provenance.js';

const supported=process.platform==='linux'&&Boolean(process.getuid?.())&&Boolean(process.getgid?.());
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'pb-owned-child-environment-'));
  try{
    await mkdir(join(root,'infrastructure','actual'),{recursive:true,mode:0o700});
    await copyFile(resolve('infrastructure/actual/approved-runtime.json'),join(root,'infrastructure','actual','approved-runtime.json'));
    await copyFile(resolve('compose.yaml'),join(root,'compose.yaml'));
    const runtime=await resolveApprovedRuntimeForHost(root);
    const template=await readFile(resolve('.env.example'),'utf8');
    const source=renderHardenedEnvironment(template,root,runtime).replace(/^APP_ACCESS_TOKEN=$/mu,'APP_ACCESS_TOKEN='+'a'.repeat(64));
    await writeFile(join(root,'.env'),source,{mode:0o600});
    const config=await readApprovedLocalConfig(root);
    for(const path of [config.backupDirectory,config.dataDirectory,config.legacyData,config.appState])await mkdir(path,{recursive:true,mode:0o700});
    await writeFile(join(config.dataDirectory,HARDENED_MARKER),HARDENED_IMAGE+'\n',{mode:0o600});
    await writeFile(join(root,'.local','hardened','.prepared-runtime.json'),JSON.stringify(enrollment(runtime))+'\n',{mode:0o600});
    return {root,config};
  }catch(error){await rm(root,{recursive:true,force:true});throw error;}
}
describe.skipIf(!supported)('approved owned child canonical environment boundary without Docker or SDK',()=>{
  it('does not export protected canonical config before the child independently reads it',async()=>{
    const protectedNames=/^(ACTUAL_IMAGE|ACTUAL_RUNTIME_PLATFORM|ACTUAL_RUNTIME_USER|ACTUAL_SERVER_DATA_DIR|ACTUAL_DATA_DIR|APP_STATE_DIR|BACKUP_DIR|BACKUP_ENCRYPTION_KEY_FILE|ACTUAL_SERVER_URL|APP_HOST|APP_PORT|DOCKER_.*|COMPOSE_.*|ACTUAL_CANDIDATE_.*|APP_ACCESS_TOKEN|APP_MAGICDNS_ORIGIN|APP_ALLOWED_ORIGINS|DEBUG|NODE_DEBUG|NODE_DEBUG_NATIVE)$/u;
    for(const name of Object.keys(process.env).filter(name=>protectedNames.test(name)))vi.stubEnv(name,undefined);
    let f:Awaited<ReturnType<typeof fixture>>|undefined;
    try{
      f=await fixture();
      const inherited={PATH:process.env.PATH,NODE_ENV:'test'};
      const childEnv=approvedOwnedChildEnvironment(f.config.values,inherited);
      expect(()=>assertNoRuntimeEnvironmentOverrides(childEnv)).not.toThrow();
      expect(childEnv.ACTUAL_RUNTIME_PLATFORM).toBeUndefined();
      expect(childEnv.APP_PORT).toBeUndefined();
      expect(childEnv.APP_ACCESS_TOKEN).toBeUndefined();
      expect(()=>approvedOwnedChildEnvironment(f!.config.values,{...inherited,ACTUAL_RUNTIME_PLATFORM:f!.config.values.ACTUAL_RUNTIME_PLATFORM})).toThrow(/overrides/);
      expect(()=>approvedOwnedChildEnvironment(f!.config.values,{...inherited,DOCKER_HOST:'synthetic-invalid'})).toThrow(/overrides/);
      expect(()=>approvedOwnedChildEnvironment(f!.config.values,{...inherited,APP_ACCESS_TOKEN:'b'.repeat(64)})).toThrow();
      const runtimeEnv=approvedOwnedRuntimeEnvironment(f.config.values,childEnv);
      expect(runtimeEnv.ACTUAL_RUNTIME_PLATFORM).toBe(f.config.values.ACTUAL_RUNTIME_PLATFORM);
      expect(runtimeEnv.APP_ACCESS_TOKEN).toBe('a'.repeat(64));
      expect(childEnv.APP_ACCESS_TOKEN).toBeUndefined();
      const uri=(file:string)=>pathToFileURL(resolve(file)).href;
      const source=`
        import {readApprovedLocalConfig,assertNoRuntimeEnvironmentOverrides} from ${JSON.stringify(uri('scripts/actual-runtime-preflight.ts'))};
        import {approvedOwnedRuntimeEnvironment} from ${JSON.stringify(uri('scripts/maintenance-approved-environment.ts'))};
        import {resolveRuntimeLaunch} from ${JSON.stringify(uri('services/api/src/runtime-launch.ts'))};
        import {loadConfig} from ${JSON.stringify(uri('services/api/src/config.ts'))};
        const root=process.argv[1];
        assertNoRuntimeEnvironmentOverrides(process.env);
        const config=await readApprovedLocalConfig(root);
        const environment=approvedOwnedRuntimeEnvironment(config.values);
        const launch=await resolveRuntimeLaunch(environment,root);
        const loaded=loadConfig(launch.environment);
        if(!launch.backupInventory||loaded.actualServerURL!=='http://127.0.0.1:5006'||loaded.port!==3000||
          loaded.localAccessToken!=='a'.repeat(64)||process.env.APP_PORT!==undefined||process.env.APP_ACCESS_TOKEN!==undefined)throw Error('fixture environment mismatch');
        process.stdout.write('APPROVED_CHILD_CONFIG_OK');
      `;
      const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',source,f.root],{env:childEnv,stdio:['ignore','pipe','pipe']});
      let output='';
      child.stdout.on('data',chunk=>{output+=String(chunk);});
      const closed=once(child,'close');
      try{await expect(closed).resolves.toEqual([0,null]);expect(output).toBe('APPROVED_CHILD_CONFIG_OK');}
      finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await closed;}}

    }finally{vi.unstubAllEnvs();if(f)await rm(f.root,{recursive:true,force:true});}
  });
});
