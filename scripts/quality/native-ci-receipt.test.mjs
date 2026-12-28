import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseNativeMarkers, buildNativeReceipt, buildNativeObservation} from './native-ci-receipt.mjs';
import {bindEnvironmentSnapshot,environmentFields,scannerReference} from './native-ci-environment.mjs';

const A='a'.repeat(40),B='b'.repeat(40),C='c'.repeat(40),D='d'.repeat(40),E='e'.repeat(40);
const hex='f'.repeat(64),digest='sha256:'+hex,repo='miguel-np/personal-budget';
const exactMarkers=[
  'PB_APPROVED_NATIVE_RESTORE_HELPER_OK linux/arm64','ACTUAL_FRESH_BOOTSTRAP_PROOF_OK',
  'ACTUAL_EXISTING_BUDGET_CONNECTION_OK: explicit review, independent download, preserved ledger, no replay, exact local reopen and absent/mismatched cache refusal.',
  'PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: envelope','PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: tracking',
  'PB_APPROVED_OWNED_RUNTIME_LIFECYCLE_OK','PB_APPROVED_WEB_BACKUP_REPEAT_OK','PB_APPROVED_OWNED_RETENTION_OBSERVATION_OK',
  'PB_APPROVED_OWNED_RESTORE_SELECTED_OK','PB_APPROVED_OWNED_RESTORE_STALE_REVIEW_DENIED_OK','PB_APPROVED_OWNED_RESTORE_SELECTION_REQUIRED_OK',
  'PUBLISHED_HARDENED_FRESH_LAUNCHER_OK','PB_APPROVED_WEB_BACKUP_FIRST_KEY_OK','PUBLISHED_HARDENED_ACCEPTANCE_OK'];
const log=exactMarkers.join('\n')+'\n';
const event={action:'synchronize',number:33,repository:{full_name:repo,id:42},pull_request:{number:33,base:{ref:'main',sha:A,repo:{full_name:repo,id:42}},head:{ref:'topic',sha:B,repo:{full_name:repo,id:42}}}};
const platform='linux/arm64';
function input(){
  return {
    log, platform, event:structuredClone(event), source:{checkout:C,tree:D,parents:[A,B],blobs:{workflow:E,runner:E,acceptance:E,lock:E,policy:E,receipt:E}},
    run:{repository:repo,repositoryId:'42',event:'pull_request',ref:'refs/pull/33/merge',sha:C,workflowSha:C,
      workflowRef:repo+'/.github/workflows/ci.yml@refs/pull/33/merge',runId:'1234',runAttempt:'1',job:'actual-update-acceptance-full-arm64'},
    environment:{node:'v26.15.1',npm:'12.2.3',runnerOS:'Linux',runnerArch:'ARM64',imageOS:'ubuntu24',imageVersion:'20261213.212.1',kernel:'6.14.0-1018-azure'},
    approved:{actualVersion:'26.12.0',sourceCommit:A,reference:'ghcr.io/miguel-np/personal-budget-actual@'+digest,platforms:{[platform]:{imageId:digest,manifestDigest:digest}}},
    image:{imageId:digest,architecture:'arm64',reference:'ghcr.io/miguel-np/personal-budget-actual@'+digest,manifestDigest:digest,sourceCommit:A},
    scan:{imageId:digest,platform,sourceCommit:A,reportedVulnerabilities:0,reportSha256:hex,dbMetadataSha256:hex},
    hashes:{report:hex,db:hex,scanIdentity:hex,policyIdentity:hex},
    completedAt:'2026-12-28T12:00:00.000Z',
  };
}
test('exact ordered native marker sequence and no raw log in receipt',()=>{
  assert.deepEqual(parseNativeMarkers('ignored private diagnostic\n'+log,platform),exactMarkers);
  const receipt=buildNativeReceipt({...input(), log:'ignored private diagnostic\n'+log});
  assert.equal(receipt.kind,'full-native-acceptance-observation');
  assert.equal(receipt.reuseAuthorized,false);
  assert.deepEqual(receipt.source.parents,[A,B]);
  assert.equal(receipt.pullRequest.number,33);
  assert(!JSON.stringify(receipt).includes('ignored private diagnostic'));
});
test('wrong/missing/duplicate/reordered native markers reject',()=>{
  for(const observed of [
    log.replace('linux/arm64','linux/amd64'), log.replace('PUBLISHED_HARDENED_ACCEPTANCE_OK\n',''),
    log+'PB_APPROVED_OWNED_RESTORE_SELECTED_OK\n',
    log.replace('PB_APPROVED_OWNED_RESTORE_SELECTED_OK\nPB_APPROVED_OWNED_RESTORE_STALE_REVIEW_DENIED_OK','PB_APPROVED_OWNED_RESTORE_STALE_REVIEW_DENIED_OK\nPB_APPROVED_OWNED_RESTORE_SELECTED_OK'),
    log.replace('PB_APPROVED_OWNED_RESTORE_SELECTED_OK','not a marker PB_APPROVED_OWNED_RESTORE_SELECTED_OK'),
  ])assert.throws(()=>parseNativeMarkers(observed,platform));
});
test('receipt binds exact run and current image/scan, mismatches never produce evidence',()=>{
  for(const alter of [
    x=>{x.run.repository='other/repo';}, x=>{x.run.sha=A;}, x=>{x.run.workflowSha=B;},
    x=>{x.run.job='actual-update-acceptance-full';},x=>{x.run.runAttempt='0';},
    x=>{x.source.parents=[B,A];},x=>{x.event.pull_request.head.sha=A;},
    x=>{x.image.architecture='amd64';},x=>{x.image.manifestDigest='sha256:'+'1'.repeat(64);},
    x=>{x.scan.reportedVulnerabilities=1;},x=>{x.scan.reportSha256='1'.repeat(64);},
    x=>{x.hashes.db='1'.repeat(64);}, x=>{x.environment.runnerArch='X64';},
  ]){const x=input();alter(x);assert.throws(()=>buildNativeReceipt(x));}
});
test('manual full acceptance on branch or tag is observed without authorizing reuse',()=>{
  for(const ref of ['refs/heads/topic','refs/tags/v0.1.0']){
    const x=input();x.run.event='workflow_dispatch';x.run.ref=ref;x.run.workflowRef=repo+'/.github/workflows/ci.yml@'+ref;
    x.event={repository:event.repository,ref:ref.startsWith('refs/tags/')?ref.slice('refs/tags/'.length):ref};
    const observed=buildNativeReceipt(x);
    assert.equal(observed.run.ref,ref);assert.equal(observed.pullRequest,null);assert.equal(observed.reuseAuthorized,false);
  }
  const x=input();x.run.event='workflow_dispatch';x.run.ref='refs/pull/33/merge';x.run.workflowRef=repo+'/.github/workflows/ci.yml@'+x.run.ref;
  assert.throws(()=>buildNativeReceipt(x));
  for(const [ref,eventRef] of [['refs/heads/topic','other'],['refs/heads/a..b','a..b'],['refs/tags/.hidden','.hidden']]){
    const bad=input();bad.run.event='workflow_dispatch';bad.run.ref=ref;bad.run.workflowRef=repo+'/.github/workflows/ci.yml@'+ref;bad.event={repository:event.repository,ref:eventRef};
    assert.throws(()=>buildNativeReceipt(bad));
  }
});

function gitFixture(cwd,args){
  return execFileSync('/usr/bin/git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
}
function fixtureFile(root,path,content){
  const destination=join(root,path);
  mkdirSync(dirname(destination),{recursive:true});
  writeFileSync(destination,content);
}
function mergeFixture(root){
  const source=join(root,'source');
  mkdirSync(source);
  const git=(...args)=>gitFixture(source,args);
  git('init','-b','main');
  git('config','user.email','synthetic@example.invalid');
  git('config','user.name','Synthetic');
  git('config','commit.gpgsign','false');
  for(const path of ['.github/workflows/ci.yml','scripts/run-approved-actual-ci.sh','scripts/actual-owned-restore-acceptance.ts','package-lock.json','scripts/quality/native-ci-receipt.mjs']){
    fixtureFile(source,path,'synthetic');
  }
  for(const path of ['scripts/quality/native-ci-host-observation.mjs','scripts/quality/native-ci-environment.mjs',
    'scripts/quality/native-ci-docker-observation.mjs','scripts/quality/native-ci-file-observation.mjs','scripts/quality/native-ci-package-fingerprint.mjs',
    'scripts/quality/native-ci-receipt.mjs','scripts/run-native-ci-observation.sh']){
    fixtureFile(source,path,readFileSync(new URL('../../'+path,import.meta.url)));
  }
  for(const path of ['scripts/scan-approved-actual.sh','scripts/restore-rename-helper.mjs','scripts/native/restore-rename-noreplace.c',
    'scripts/maintenance-owner-provenance.mjs','scripts/maintenance-owner-kernel-lease.mjs','scripts/actual-runtime-preflight.ts',
    'scripts/hardened-candidate-fixture.ts','.nvmrc','scripts/quality/native-ci-applicability.mjs'])fixtureFile(source,path,'synthetic');
  fixtureFile(source,'scripts/run-approved-actual-ci.sh',"#!/usr/bin/env bash\nset -eu\n[[ \"$1\" == smoke ]]\nprintf '%s\\n' PUBLISHED_HARDENED_APPLICATION_READY PUBLISHED_HARDENED_ACTIVE_API_BACKUP_REJECTED PUBLISHED_HARDENED_APPLICATION_STOPPED\n[[ \"\${PB_SYNTHETIC_FAIL:-0}\" == 0 ]] || exit 19\n");
  const fixture=input();
  fixture.approved.platforms['linux/amd64']=fixture.approved.platforms['linux/arm64'];
  fixtureFile(source,'infrastructure/actual/approved-runtime.json',JSON.stringify(fixture.approved));
  git('add','.');git('commit','-m','base');
  const base=git('rev-parse','HEAD');
  git('checkout','-b','topic');fixtureFile(source,'topic.txt','topic');git('add','.');git('commit','-m','topic');
  const head=git('rev-parse','HEAD');
  git('checkout','main');git('merge','--no-ff','-m','synthetic review','topic');
  return {source,base,head,checkout:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}')};
}
function prepareCliFixture(root,checkout,merge){
  const fixture=input(), platform=process.arch==='x64'?'linux/amd64':'linux/arm64';
  fixture.approved.platforms[platform]=fixture.approved.platforms['linux/arm64'];
  fixture.image.architecture=platform.split('/')[1];fixture.scan.platform=platform;
  const bytes='synthetic scan',hash=createHash('sha256').update(bytes).digest('hex');
  fixture.scan.reportSha256=hash;fixture.scan.dbMetadataSha256=hash;
  fixtureFile(checkout,'actual-hardened-trivy.json',bytes);
  fixtureFile(checkout,'actual-hardened-trivy-db.json',bytes);
  fixtureFile(checkout,'actual-hardened-identity.json',JSON.stringify(fixture.scan));
  fixtureFile(checkout,'actual-approved-policy-identity.json',JSON.stringify(fixture.image));
  fixture.event.pull_request.base.sha=merge.base;fixture.event.pull_request.head.sha=merge.head;
  const eventPath=join(root,'event.json'),logPath=join(root,'acceptance.log'),output=join(root,'receipt.json');
  writeFileSync(eventPath,JSON.stringify(fixture.event));
  writeFileSync(logPath,log.replace('linux/arm64',platform));
  const env={...process.env,CI:'true',GITHUB_ACTIONS:'true',GITHUB_WORKSPACE:checkout,
      GITHUB_REPOSITORY:repo,GITHUB_REPOSITORY_ID:'42',GITHUB_EVENT_NAME:'pull_request',GITHUB_REF:fixture.run.ref,
      GITHUB_SHA:merge.checkout,GITHUB_WORKFLOW_SHA:merge.checkout,GITHUB_WORKFLOW_REF:fixture.run.workflowRef,
      GITHUB_RUN_ID:'1234',GITHUB_RUN_ATTEMPT:'1',GITHUB_JOB:platform==='linux/amd64'?'actual-update-acceptance-full':'actual-update-acceptance-full-arm64',
      GITHUB_EVENT_PATH:eventPath,RUNNER_OS:'Linux',RUNNER_ARCH:platform==='linux/amd64'?'X64':'ARM64'};
  return {env,logPath,output,platform};
}
function receiptCliFixture(root,checkout,merge,shallow){
  const {env,logPath,output}=prepareCliFixture(root,checkout,merge);
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./native-ci-receipt.mjs',import.meta.url)),logPath,output],{cwd:checkout,encoding:'utf8',env});
  assert.equal(result.status,0,shallow?'Depth-one actual checkout must retain raw ordered merge parents: '+result.stderr:result.stderr);
  const receipt=JSON.parse(readFileSync(output,'utf8'));
  assert.deepEqual(receipt.source.parents,[merge.base,merge.head]);assert.equal(receipt.source.tree,merge.tree);assert.equal(receipt.reuseAuthorized,false);
}
test('real receipt CLI retains raw ordered parents in both full and shallow PR checkout',{skip:process.platform!=='linux'},()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'pb-native-parent-receipt-')));
  try{
    const merge=mergeFixture(root);
    for(const shallow of [false,true]){
      const checkout=join(root,shallow?'shallow':'full');
      gitFixture(root,['clone',...(shallow?['--depth','1']:[]),pathToFileURL(merge.source).href,checkout]);
      assert.equal(gitFixture(checkout,['rev-parse','--is-shallow-repository']),String(shallow));
      assert.equal(gitFixture(checkout,['rev-list','--parents','-n','1','HEAD']).split(' ').length,shallow?1:3);
      receiptCliFixture(root,checkout,merge,shallow);
      rmSync(join(root,'receipt.json'));
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

const extraObservationBlobs=['collector','environment','dockerObservation','fileObservation','packageObservation','scanRunner','nativeHelper','nativeSource','ownerProvenance','ownerKernel','runtimePreflight','fixture','nodePin','applicability','observationRunner'];
const smokeMarkers=['PUBLISHED_HARDENED_APPLICATION_READY','PUBLISHED_HARDENED_ACTIVE_API_BACKUP_REJECTED','PUBLISHED_HARDENED_APPLICATION_STOPPED'];
function observationInput(mode){
  const x=input();
  x.mode=mode;
  Object.assign(x.source.blobs,Object.fromEntries(extraObservationBlobs.map(key=>[key,E])));
  if(mode==='smoke'){x.run.job='actual-container-smoke-arm64';x.log=smokeMarkers.join('\n')+'\n';}
  const binding={checkout:x.source.checkout,runId:x.run.runId,runAttempt:x.run.runAttempt,job:x.run.job,platform:x.platform};
  const fields=Object.fromEntries(environmentFields.map(key=>[key,hex]));
  x.before=bindEnvironmentSnapshot(binding,'before',fields,null);
  x.after=bindEnvironmentSnapshot(binding,'after',fields,{reference:scannerReference,imageId:digest,architecture:'arm64'});
  return x;
}
test('v2 full and fresh smoke preserve exact native evidence, separately bind observed environment, never authorize reuse',()=>{
  for(const mode of ['full','smoke']){
    const x=observationInput(mode),receipt=buildNativeObservation(x);
    assert.equal(receipt.schemaVersion,2);
    assert.equal(receipt.kind,mode==='full'?'full-native-acceptance-observation':'current-native-smoke-observation');
    assert.equal(receipt.reuseAuthorized,false);
    assert.equal(receipt.environmentEvidence.kind,'observed');
    assert.deepEqual(receipt.markers,mode==='full'?exactMarkers:smokeMarkers);
    x.before=null;
    assert.deepEqual(buildNativeObservation(x).environmentEvidence,{kind:'unavailable',reason:'missing-observation'});
    // Unavailable environment does not disguise a failed canonical proof.
    x.log='missing';assert.throws(()=>buildNativeObservation(x));
  }
});
test('v2 refuses missing source identity, wrong job, mode-confused markers and stale or invalid scan',()=>{
  for(const alter of [
    x=>{delete x.source.blobs.collector;},x=>{x.run.job='actual-update-acceptance-full-arm64';},
    x=>{x.log=log;},x=>{x.scan.reportedVulnerabilities=1;},x=>{x.mode='unknown';},
  ]){const x=observationInput('smoke');alter(x);assert.throws(()=>buildNativeObservation(x));}
});

test('actual observation wrapper cannot emit smoke receipt after canonical failure even with all markers; successful synthetic entry emits unavailable observational v2',{skip:process.platform!=='linux'},()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'pb-native-v2-wrapper-')));
  try{
    const merge=mergeFixture(root),checkout=join(root,'shallow');
    gitFixture(root,['clone','--depth','1',pathToFileURL(merge.source).href,checkout]);
    const {env,platform}=prepareCliFixture(root,checkout,merge);
    Object.assign(env,{NODE_ENV:'test',RUNNER_TEMP:root,RUNNER_ENVIRONMENT:'self-hosted',GITHUB_JOB:platform==='linux/amd64'?'actual-container-smoke':'actual-container-smoke-arm64'});
    const output=join(root,'pb-native-smoke-observation.json');
    const run=fail=>spawnSync('/usr/bin/bash',['scripts/run-native-ci-observation.sh','smoke'],{cwd:checkout,encoding:'utf8',env:{...env,PB_SYNTHETIC_FAIL:fail?'1':'0'}});
    const failed=run(true);assert.equal(failed.status,19,failed.stderr);
    assert.throws(()=>readFileSync(output),{code:'ENOENT'});
    const passed=run(false);assert.equal(passed.status,0,passed.stderr);
    const receipt=JSON.parse(readFileSync(output,'utf8'));
    assert.equal(receipt.schemaVersion,2);assert.equal(receipt.kind,'current-native-smoke-observation');
    assert.equal(receipt.reuseAuthorized,false);assert.deepEqual(receipt.markers,smokeMarkers);
    assert.deepEqual(receipt.environmentEvidence,{kind:'unavailable',reason:'host'});
  }finally{rmSync(root,{recursive:true,force:true});}
});
