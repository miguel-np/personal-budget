import {describe,expect,it} from 'vitest';
import {initialApprovedRestoreStartupRecord,nextApprovedRestoreStartupRecord,encodeApprovedRestoreStartupRecord,decodeApprovedRestoreStartupRecord} from '../../../scripts/approved-restore-startup-record.js';
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444'] as const;
const h=(s:string)=>s.repeat(64);
const identity={dev:'1',ino:'7',uid:'1000',gid:'1000',mode:String(0o40700)};
function plan(){return initialApprovedRestoreStartupRecord({operationId:ids[0],ownerBootId:ids[1],previousApiBootId:ids[2],previousContextKey:h('1'),previousMovementContext:h('2'),installedRecordHash:h('3'),transcriptHash:h('4'),enrollmentIntentHash:h('5'),enrollmentCreatedHash:h('6'),containerId:h('a'),imageId:'sha256:'+h('b'),platform:'linux/amd64',actualIdentity:identity,cacheIdentity:{...identity,ino:'8'}});}
function observed(previousBudget:'present'|'absent'){
 const running=nextApprovedRestoreStartupRecord(plan(),{kind:'actual-started',mountIdentity:identity});
 return nextApprovedRestoreStartupRecord(running,{kind:'inventory-observed',inventoryHash:h('7'),previousBudget});
}
describe('canonical approved restore startup records (no authority)',()=>{
 it('round-trips exact fixed milestones and keeps gates fenced until new exact proof',()=>{
  const inventory=observed('present'),started=nextApprovedRestoreStartupRecord(inventory,{kind:'api-started',freshApiBootId:ids[3]});
  const ready=nextApprovedRestoreStartupRecord(started,{kind:'fenced-ready',status:'configured',contextKey:h('1'),movementContext:h('8')});
  expect(ready).toMatchObject({sequence:4,phase:'fenced-ready',freshApiBootId:ids[3],inventoryHash:h('7'),previousBudget:'present',status:'configured'});
  expect(decodeApprovedRestoreStartupRecord(encodeApprovedRestoreStartupRecord(ready))).toEqual(ready);
  expect(()=>decodeApprovedRestoreStartupRecord(encodeApprovedRestoreStartupRecord(ready)+'\n')).toThrow();
 });
 it('refuses skipped stages, wrong mount, owner/api aliases, old movement and automatic substitute',()=>{
  expect(()=>nextApprovedRestoreStartupRecord(plan(),{kind:'inventory-observed',inventoryHash:h('7'),previousBudget:'present'})).toThrow();
  expect(()=>nextApprovedRestoreStartupRecord(plan(),{kind:'actual-started',mountIdentity:{...identity,ino:'9'}})).toThrow();
  const inventory=observed('present');
  expect(()=>nextApprovedRestoreStartupRecord(inventory,{kind:'api-started',freshApiBootId:ids[2]})).toThrow();
  const started=nextApprovedRestoreStartupRecord(inventory,{kind:'api-started',freshApiBootId:ids[3]});
  expect(()=>nextApprovedRestoreStartupRecord(started,{kind:'fenced-ready',status:'configured',contextKey:h('1'),movementContext:h('2')})).toThrow();
  expect(()=>nextApprovedRestoreStartupRecord(started,{kind:'fenced-ready',status:'configured',contextKey:h('9'),movementContext:h('8')})).toThrow();
 });
 it('missing prior budget requires explicit selection and uncertainty is terminal',()=>{
  const started=nextApprovedRestoreStartupRecord(observed('absent'),{kind:'api-started',freshApiBootId:ids[3]});
  expect(()=>nextApprovedRestoreStartupRecord(started,{kind:'fenced-ready',status:'configured',contextKey:h('1'),movementContext:h('8')})).toThrow();
  const ready=nextApprovedRestoreStartupRecord(started,{kind:'fenced-ready',status:'budget_selection_required',contextKey:null,movementContext:null});
  expect(ready.status).toBe('budget_selection_required');
  const uncertain=nextApprovedRestoreStartupRecord(started,{kind:'uncertain'});
  expect(()=>nextApprovedRestoreStartupRecord(uncertain,{kind:'fenced-ready',status:'budget_selection_required',contextKey:null,movementContext:null})).toThrow();
 });
});
