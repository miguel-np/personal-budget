import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildEnvironmentEvidence, bindEnvironmentSnapshot, environmentFields, scannerReference} from './native-ci-environment.mjs';

const binding={checkout:'a'.repeat(40),runId:'1234',runAttempt:'1',job:'actual-update-acceptance-full',platform:'linux/amd64'};
const fields=Object.fromEntries(environmentFields.map(key=>[key,'b'.repeat(64)]));
const scanner={reference:scannerReference,imageId:'sha256:'+'c'.repeat(64),architecture:'amd64'};
const capture=(phase,change={})=>({...bindEnvironmentSnapshot(binding,phase,fields,phase==='after'?scanner:null),...change});
test('exact bound pre/post host observations and post-only scanner produce non-authoritative digest',()=>{
  const result=buildEnvironmentEvidence(binding,capture('before'),capture('after'));
  assert.equal(result.kind,'observed');
  assert.match(result.fingerprintSha256,/^[a-f0-9]{64}$/u);
  assert.deepEqual(result.fields,fields);
  assert.deepEqual(result.scanner,scanner);
  assert.equal(buildEnvironmentEvidence(binding,capture('before'),capture('after')).fingerprintSha256,result.fingerprintSha256);
});
test('every missing, unknown, changed, foreign or extra observation fails closed',()=>{
  for(const key of environmentFields){
    const changed={...fields,[key]:'e'.repeat(64)};
    assert.equal(buildEnvironmentEvidence(binding,capture('before'),capture('after',{fields:changed})).kind,'unavailable');
    const missing={...fields};delete missing[key];
    assert.equal(buildEnvironmentEvidence(binding,capture('before'),capture('after',{fields:missing})).kind,'unavailable');
  }
  for(const change of [{binding:{...binding,checkout:'d'.repeat(40)}},{phase:'before'},{scanner:null},{scanner:{...scanner,architecture:'arm64'}},{extra:'secret'},{fields:{...fields,extra:'a'.repeat(64)}}]){
    const result=buildEnvironmentEvidence(binding,capture('before'),capture('after',change));
    assert.deepEqual(result,{kind:'unavailable',reason:'invalid-observation'});
  }
  assert.deepEqual(buildEnvironmentEvidence(binding,null,capture('after')),{kind:'unavailable',reason:'missing-observation'});
  assert.deepEqual(buildEnvironmentEvidence(binding,capture('before',{scanner}),capture('after')),{kind:'unavailable',reason:'invalid-observation'});
});
test('unavailable host reason stays enum-only and cannot be converted to observed',()=>{
  const unavailable={...bindEnvironmentSnapshot(binding,'before',null,null,'toolchain')};
  assert.deepEqual(buildEnvironmentEvidence(binding,unavailable,capture('after')),{kind:'unavailable',reason:'toolchain'});
  assert.deepEqual(buildEnvironmentEvidence(binding,{...unavailable,reason:'raw secret'},capture('after')),{kind:'unavailable',reason:'invalid-observation'});
});
