import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { completedRestoreSteps, trackRestoreOperation, withRestoreProofDiagnostics, observeRestoreProofStep, recordRestoreProofMetric, restoreAcceptanceEvent } from './restore-proof-diagnostics.mjs';

test('finite proof trace never emits arbitrary errors, source material, identifiers or metric labels', async()=>{
  const logs=[],secret='private-secret-raw-path';
  const original=Error(secret);original.name=secret;
  await assert.rejects(withRestoreProofDiagnostics(()=>observeRestoreProofStep('restore-accept',async()=>{
    recordRestoreProofMetric('kernel-prerequisite',4);
    recordRestoreProofMetric(secret,123);
    throw original;
  }),line=>logs.push(line)),error=>error===original);
  assert.equal(logs.length,2);assert.equal(logs[0].step,'restore-accept');assert.equal(logs[0].edge,'start');
  assert.equal(logs[1].edge,'failed');assert.equal(logs[1].errorKind,'other');
  assert.deepEqual(logs[1].metrics,{'kernel-prerequisite':{count:1,elapsedMs:4}});
  assert(!JSON.stringify(logs).includes(secret));
});
test('without active fixture trace no output or changes; sink failure cannot change actual action result',async()=>{
  assert.equal(await observeRestoreProofStep('restore-accept',async()=>42),42);
  assert.equal(await withRestoreProofDiagnostics(()=>observeRestoreProofStep('restore-accept',async()=>7),()=>{throw Error('sink');}),7);
});
test('native HTTP evidence retains only known phase/status/error semantics',()=>{
  const redacted=restoreAcceptanceEvent('poll',{status:503,body:{error:{code:'RESTORE_UNAVAILABLE',message:'private'},data:{phase:'failed',operationId:'private',safetyArchive:'verified',restoredData:'unknown',runtime:'unknown',secret:'private'}}});
  assert.deepEqual(redacted,{stage:'poll',httpStatus:503,errorCode:'RESTORE_UNAVAILABLE',maintenance:{phase:'failed',safetyArchive:'verified',restoredData:'unknown',runtime:'unknown'}});
  const unknown=restoreAcceptanceEvent('poll',{status:777,body:{error:{code:'private'},data:{phase:'private',runtime:'private'}}});
  assert.deepEqual(unknown,{stage:'poll',httpStatus:'other',errorCode:'other',maintenance:{}});
  assert(!JSON.stringify([redacted,unknown]).includes('private'));
});

test('guarded preview stages preserve exact failure identity and report nested owner costs without private material',async()=>{
  const logs=[],failure=Error('Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.');
  await assert.rejects(withRestoreProofDiagnostics(()=>observeRestoreProofStep('review-preview',()=>observeRestoreProofStep('review-archive',async()=>{
    recordRestoreProofMetric('owner-lock',25);throw failure;
  })),line=>logs.push(line)),error=>error===failure);
  assert.deepEqual(logs.map(({step,edge})=>({step,edge})),[
    {step:'review-preview',edge:'start'},{step:'review-archive',edge:'start'},
    {step:'review-archive',edge:'failed'},{step:'review-preview',edge:'failed'}]);
  assert.equal(logs[2].reason,'archive-readback');assert.deepEqual(logs[2].metrics,{'owner-lock':{count:1,elapsedMs:25}});
  assert(!JSON.stringify(logs).includes(failure.message));
});

test('restore waiting only credits distinct completed steps for the same live operation',async()=>{
  const move=n=>observeRestoreProofStep('switch-move-result',async()=>{},n);
  await assert.rejects(trackRestoreOperation('one',async()=>{
    await move(1);await move(1);await move(2);
    assert.equal(completedRestoreSteps('one'),2);
    assert.equal(completedRestoreSteps('two'),0);
    await assert.rejects(observeRestoreProofStep('retire-history',async()=>{throw Error('failed');}));
    assert.equal(completedRestoreSteps('one'),2);
    throw Error('abort');
  },()=>{}),/abort/);
  assert.equal(completedRestoreSteps('one'),0);
});
