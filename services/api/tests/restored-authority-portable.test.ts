import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import type { RestoredOwnedChildGrant } from '../../../scripts/maintenance-restored-api-provenance.mjs';
import type { RetiredRestoreAdmissionGrant, RestoredPolicyStartupGrant } from '../../../scripts/maintenance-restored-retired-provenance.mjs';

// These are contract doubles for the *outer provenance verifier*, not real
// owner, child, history or filesystem proof. Test only scoped token lifecycle.
const verify=vi.hoisted(()=>({startup:vi.fn(),admission:vi.fn(),policy:vi.fn()}));
vi.mock('../../../scripts/maintenance-restored-api-provenance.mjs',()=>({verifyRestoredOwnedChildProvenance:verify.startup}));
vi.mock('../../../scripts/maintenance-restored-retired-provenance.mjs',()=>({verifyRetiredRestoreAdmission:verify.admission,verifyRestoredPolicyStartup:verify.policy}));
const uuid=(digit:string)=>digit.repeat(8)+'-0000-4000-8000-'+digit.repeat(12);
const h=(digit:string)=>digit.repeat(64);
const root=join('synthetic','restore-root');
const ownership={ownerBootId:uuid('1'),bootId:uuid('4'),privatePort:1234};
const startup={ownerBootId:ownership.ownerBootId,operationId:uuid('2'),previousApiBootId:uuid('3'),freshApiBootId:ownership.bootId,
  previousContextKey:h('a'),previousMovementContext:h('b'),installedRecordHash:h('c'),enrollmentRecordHash:h('d'),inventoryDigest:h('e'),
  probeDirectory:join('synthetic','probe'),cacheIdentity:{dev:'1',ino:'7',uid:'1000',gid:'1000',mode:'16832'},inventory:[]} as unknown as RestoredOwnedChildGrant;
const admission={version:1,kind:'retired-restore-admission',ownerBootId:ownership.ownerBootId,operationId:startup.operationId,freshApiBootId:ownership.bootId,
  retiredHistoryHash:h('1'),policyHash:h('2'),inventoryDigest:startup.inventoryDigest,contextKey:null,movementContext:null,cacheLocalId:null} as const satisfies RetiredRestoreAdmissionGrant;
const policy={version:1,kind:'restored-cache-policy',ownerBootId:ownership.ownerBootId,apiBootId:ownership.bootId,operationId:startup.operationId,
  retiredHistoryHash:h('1'),policyHash:h('2'),imageId:'sha256:'+h('3'),platform:'linux/amd64',parentPid:1000,childPid:1001} as const satisfies RestoredPolicyStartupGrant;
const ready={contextKey:null,movementContext:null,inventoryDigest:startup.inventoryDigest,cacheLocalId:null};
const expectedIdentity={ownerBootId:ownership.ownerBootId,operationId:startup.operationId,freshApiBootId:ownership.bootId,installedRecordHash:startup.installedRecordHash,
  enrollmentRecordHash:startup.enrollmentRecordHash,status:'budget_selection_required' as const,contextKey:null,inventoryDigest:startup.inventoryDigest,cacheLocalId:null};
beforeEach(()=>{vi.resetModules();verify.startup.mockResolvedValue(startup);verify.admission.mockResolvedValue(admission);verify.policy.mockResolvedValue(policy);});
const startupModule=()=>import('../src/restored-sdk-startup-authority.js');
const admissionModule=()=>import('../src/restored-sdk-admission-authority.js');
it('startup proof requires a separate verified enrollment, is bound to the exact root, and is consumed before readback',async()=>{
  const module=await startupModule();
  for(const forged of [null,'raw-claim',{},startup]){
    await expect(module.assertRestoredSdkStartupScope(root,forged)).rejects.toThrow();
    await expect(module.assertRestoredSdkStartupAuthority(forged)).rejects.toThrow();
  }
  expect(verify.startup).not.toHaveBeenCalled();
  const proof=await module.prepareRestoredSdkStartupAuthority(root,ownership,startup);
  expect(Object.isFrozen(proof)).toBe(true);
  await expect(module.prepareRestoredSdkStartupAuthority(root,ownership,startup)).rejects.toThrow();
  await expect(module.assertRestoredSdkStartupScope(root+'-other',proof)).rejects.toThrow();
  await module.assertRestoredSdkStartupScope(root,proof);
  const grant=await module.assertRestoredSdkStartupAuthority(proof);
  expect(grant).toMatchObject({operationId:startup.operationId,cacheDirectory:join(root,'.local','hardened','actual-api','sdk-cache-v1'),stateDirectory:join(root,'.local','hardened','app-state'),legacyDirectory:join(root,'.local','hardened','actual-api')});
  expect(Object.isFrozen(grant)).toBe(true);
  await expect(module.assertRestoredSdkStartupAuthority(proof)).rejects.toThrow();
  await expect(module.assertRestoredSdkStartupScope(root,proof)).rejects.toThrow();
  expect(verify.startup).toHaveBeenCalledTimes(3);
});
it('concurrent startup provenance completion cannot enroll two capabilities',async()=>{
  const module=await startupModule();
  let resolve!: (value:unknown)=>void;
  verify.startup.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
  const pending=module.prepareRestoredSdkStartupAuthority(root,ownership,startup);
  await vi.waitFor(()=>expect(verify.startup).toHaveBeenCalledOnce());
  const proof=await module.prepareRestoredSdkStartupAuthority(root,ownership,startup);
  resolve(startup);
  await expect(pending).rejects.toThrow();
  expect(await module.assertRestoredSdkStartupAuthority(proof)).toMatchObject({operationId:startup.operationId});
});
it('failed startup reauthentication consumes the token, no retry',async()=>{
  const module=await startupModule();
  const proof=await module.prepareRestoredSdkStartupAuthority(root,ownership,startup);
  verify.startup.mockRejectedValueOnce(Error('lost evidence'));
  await expect(module.assertRestoredSdkStartupAuthority(proof)).rejects.toThrow('lost evidence');
  await expect(module.assertRestoredSdkStartupAuthority(proof)).rejects.toThrow();
  expect(verify.startup).toHaveBeenCalledTimes(2);
});
it('retired admission binds exact private readiness and accepts only once',async()=>{
  const module=await admissionModule();
  for(const forged of [null,'raw-claim',{},admission])await expect(module.assertRestoredSdkAdmissionAuthority(forged,expectedIdentity)).rejects.toThrow();
  expect(verify.admission).not.toHaveBeenCalled();
  const proof=await module.prepareRestoredSdkAdmissionAuthority(root,ownership,startup,admission,ready);
  await expect(module.prepareRestoredSdkAdmissionAuthority(root,ownership,startup,admission,ready)).rejects.toThrow();
  await expect(module.assertRestoredSdkAdmissionAuthority(proof,{...expectedIdentity,cacheLocalId:uuid('9')})).rejects.toThrow();
  await module.assertRestoredSdkAdmissionAuthority(proof,expectedIdentity);
  await expect(module.assertRestoredSdkAdmissionAuthority(proof,expectedIdentity)).rejects.toThrow();
  expect(verify.admission).toHaveBeenCalledTimes(2);
});
it('selected retired context is a distinct configured readiness, and failed reauthentication consumes admission',async()=>{
  const module=await admissionModule(),selected={...admission,contextKey:h('f'),movementContext:h('9'),cacheLocalId:uuid('9')};
  const identity={...expectedIdentity,status:'configured' as const,contextKey:selected.contextKey,cacheLocalId:selected.cacheLocalId};
  verify.admission.mockResolvedValue(selected);
  const proof=await module.prepareRestoredSdkAdmissionAuthority(root,ownership,startup,selected,{contextKey:selected.contextKey,movementContext:selected.movementContext,inventoryDigest:selected.inventoryDigest,cacheLocalId:selected.cacheLocalId});
  verify.admission.mockRejectedValueOnce(Error('lost retirement evidence'));
  await expect(module.assertRestoredSdkAdmissionAuthority(proof,identity)).rejects.toThrow('lost retirement evidence');
  await expect(module.assertRestoredSdkAdmissionAuthority(proof,identity)).rejects.toThrow();
});
it('failed retirement enrollment cannot be replayed and ordinary policy is a separately bound scope',async()=>{
  const module=await admissionModule();verify.admission.mockRejectedValueOnce(Error('invalid history'));
  await expect(module.prepareRestoredSdkAdmissionAuthority(root,ownership,startup,admission,ready)).rejects.toThrow('invalid history');
  await expect(module.prepareRestoredSdkAdmissionAuthority(root,ownership,startup,admission,ready)).rejects.toThrow();
  for(const forged of [null,'raw',{},policy])await expect(module.assertRestoredPolicyStartupAuthority(root,forged)).rejects.toThrow();
  const proof=await module.prepareRestoredPolicyStartupAuthority(root,ownership,policy);
  await expect(module.prepareRestoredPolicyStartupAuthority(root,ownership,policy)).rejects.toThrow();
  await expect(module.assertRestoredPolicyStartupAuthority(root+'-other',proof)).rejects.toThrow();
  await module.assertRestoredPolicyStartupAuthority(root,proof);
  await expect(module.assertRestoredSdkAdmissionAuthority(proof,expectedIdentity)).rejects.toThrow();
  verify.policy.mockRejectedValueOnce(Error('policy drift'));
  await expect(module.assertRestoredPolicyStartupAuthority(root,proof)).rejects.toThrow('policy drift');
});
