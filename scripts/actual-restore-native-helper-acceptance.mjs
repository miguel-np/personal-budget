import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { machine } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { assertPublishedAcceptanceRoot } from './hardened-candidate-fixture.ts';
import { assertEnrollment, readApprovedLocalConfig } from './actual-runtime-preflight.ts';
import { inspectRuntimeOwnerPresence, withActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import {
  assertRestoreRenameCompilerPrerequisite, prepareApprovedRestoreRenameHelper,
  verifyApprovedRestoreRenameHelper, releaseApprovedRestoreRenameHelper,
} from './restore-rename-helper.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const unavailable=()=>Error('Published native restore helper acceptance could not be verified; no restore was attempted.');
const count=(output,key)=>Number(new RegExp('^# '+key+' (\\d+)$','mu').exec(output)?.[1]);
async function approvedBuild(){
  const local=join(root,'.local'),hardened=join(local,'hardened');
  const before=(await readdir(local)).sort(),hardenedBefore=(await readdir(hardened)).sort();
  if(before.some(name=>name.startsWith('.restore-native-helper-'))||await inspectRuntimeOwnerPresence(root)!=='absent')throw unavailable();
  await assertRestoreRenameCompilerPrerequisite();
  await withActualRuntimeLockLease(root,async lease=>{
    await assert.rejects(verifyApprovedRestoreRenameHelper(root,lease,{}));
    const proof=await prepareApprovedRestoreRenameHelper(root,lease);
    await verifyApprovedRestoreRenameHelper(root,lease,proof);
    await releaseApprovedRestoreRenameHelper(root,lease,proof);
    await assert.rejects(verifyApprovedRestoreRenameHelper(root,lease,proof));
  });
  assert.deepEqual((await readdir(local)).sort(),before);
  assert.deepEqual((await readdir(hardened)).sort(),hardenedBefore);
  if(await inspectRuntimeOwnerPresence(root)!=='absent')throw unavailable();
}
async function nativeProofs(){
  const {stdout}=await promisify(execFile)(process.execPath,[
    '--test','--test-reporter=tap','--test-concurrency=1',
    'scripts/restore-rename-noreplace.test.mjs','scripts/restore-rename-helper.test.mjs',
  ],{cwd:root,env:{PATH:'/usr/bin:/bin',LC_ALL:'C',NODE_ENV:'test',TMPDIR:process.env.RUNNER_TEMP},timeout:120_000,maxBuffer:131_072});
  // Both suites must actually run on this native nonroot host. Never treat a
  // skipped or incomplete test run as proof of the required primitive.
  if(count(stdout,'tests')!==30||count(stdout,'pass')!==30||
    ['fail','cancelled','skipped','todo'].some(key=>count(stdout,key)!==0))throw unavailable();
}
try{
  await assertPublishedAcceptanceRoot(root);
  if(process.platform!=='linux'||!process.getuid?.()||!process.getgid?.()||
    !((process.arch==='x64'&&machine()==='x86_64')||(process.arch==='arm64'&&machine()==='aarch64')))throw unavailable();
  const config=await readApprovedLocalConfig(root);
  const platform=process.arch==='x64'?'linux/amd64':'linux/arm64';
  if(config.runtime.identity.platform!==platform)throw unavailable();
  await assertEnrollment(root,config.runtime);
  await approvedBuild();
  await nativeProofs();
  await assertPublishedAcceptanceRoot(root);
  process.stdout.write('PB_APPROVED_NATIVE_RESTORE_HELPER_OK '+platform+'\n');
}catch{
  // Never emit child output, the environment, credentials, or raw paths.
  throw unavailable();
}
