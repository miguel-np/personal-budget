import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseNativeMarkers, buildNativeReceipt} from './native-ci-receipt.mjs';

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
    log, platform, event, source:{checkout:C,tree:D,parents:[A,B],blobs:{workflow:E,runner:E,acceptance:E,lock:E,policy:E,receipt:E}},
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
