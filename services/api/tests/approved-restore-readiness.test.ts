import { describe,expect,it } from 'vitest';
import { matchRestoreReadiness,restoreSelectionFromVerifiedInventory } from '../../../scripts/approved-restore-readiness.js';

const key=(digit:string)=>digit.repeat(64);
const uuid=(digit:string)=>digit.repeat(8)+'-0000-4000-8000-'+digit.repeat(12);
const expected={
  ownerBootId:uuid('1'),operationId:uuid('2'),previousApiBootId:uuid('3'),freshApiBootId:uuid('4'),
  previousContextKey:key('a'),previousMovementContext:key('b'),installedRecordHash:key('c'),
  imageId:'sha256:'+key('d'),platform:'linux/amd64',containerId:key('e'),
  installedActualIdentity:{dev:'31',ino:'17'},
};
const selected={
  ...expected,kind:'restore-full',actualHealth:'healthy',bindTarget:'/data',boundActualIdentity:{dev:'31',ino:'17'},
  frontendGate:'fenced',apiGate:'fenced',creationPending:false,
  inventoryBefore:[key('a'),key('f')],inventoryAfter:[key('f'),key('a')],
  contextKey:key('a'),movementContext:key('9'),readyStatus:'configured',
};

describe('dormant restore readiness contract (structural matching only)',()=>{
  it('only allows the previous active key, otherwise explicitly requires selection',()=>{
    expect(restoreSelectionFromVerifiedInventory(key('a'),[key('f'),key('a')])).toEqual({kind:'require-previous',key:key('a')});
    expect(restoreSelectionFromVerifiedInventory(key('a'),[key('f')])).toEqual({kind:'selection-required'});
    expect(restoreSelectionFromVerifiedInventory(key('a'),[])).toEqual({kind:'selection-required'});
    for(const entries of [[key('a'),key('a')],['broken'],null,undefined])expect(()=>restoreSelectionFromVerifiedInventory(key('a'),entries)).toThrow();
  });
  it('rejects a capped inventory, sparse/accessor arrays and unknown availability',()=>{
    const capped=Array.from({length:1000},(_,index)=>index.toString(16).padStart(64,'0'));
    expect(()=>restoreSelectionFromVerifiedInventory(key('a'),capped)).toThrow();
    expect(()=>restoreSelectionFromVerifiedInventory(key('a'),new Array(1))).toThrow();
    let called=false;
    const entries=[key('a')];
    Object.defineProperty(entries,'0',{get(){called=true;return key('a');}});
    expect(()=>restoreSelectionFromVerifiedInventory(key('a'),entries)).toThrow();
    expect(called).toBe(false);
  });
  it('matches positive independent inventory and fresh configured context',()=>{
    expect(matchRestoreReadiness(expected,selected)).toEqual({status:'configured',contextKey:key('a'),movementContext:key('9')});
  });
  it('requires positive fresh inventory and explicit null context when old budget absent, even with one other budget',()=>{
    const missing={...selected,inventoryBefore:[key('f')],inventoryAfter:[key('f')],contextKey:null,movementContext:null,readyStatus:'budget_selection_required'};
    expect(matchRestoreReadiness(expected,missing)).toEqual({status:'budget_selection_required',contextKey:null,movementContext:null});
    expect(matchRestoreReadiness(expected,{...missing,inventoryBefore:[],inventoryAfter:[]})).toEqual({status:'budget_selection_required',contextKey:null,movementContext:null});
    for(const patch of [{contextKey:key('f'),movementContext:key('9'),readyStatus:'configured'},{readyStatus:'not_configured'},{inventoryBefore:null},{inventoryBefore:[key('a'),key('f')]},{inventoryAfter:[key('f'),key('f')]}])
      expect(()=>matchRestoreReadiness(expected,{...missing,...patch})).toThrow();
  });
  it.each([
    {kind:'backup'}, {ownerBootId:uuid('8')}, {operationId:uuid('8')}, {freshApiBootId:uuid('3')},
    {installedRecordHash:key('1')},{containerId:key('1')},{imageId:'sha256:'+key('1')},{platform:'linux/arm64'},
    {actualHealth:'running'},{bindTarget:'/wrong'},{boundActualIdentity:{dev:'31',ino:'18'}},
    {frontendGate:'open'},{apiGate:'open'},{creationPending:true},{contextKey:key('f')},{movementContext:key('b')},
    {movementContext:key('a')},{readyStatus:'budget_selection_required'},{inventoryAfter:[key('a')]},
    {inventoryBefore:[key('a'),key('a')]},{unexpected:true},
  ])('rejects mismatched evidence: %j',patch=>{
    expect(()=>matchRestoreReadiness(expected,{...selected,...patch})).toThrow('not established');
  });
  it('rejects unknown old context, repeated boots, nonplain and accessor inputs without calling getters',()=>{
    expect(()=>matchRestoreReadiness({...expected,previousContextKey:null},selected)).toThrow();
    expect(()=>matchRestoreReadiness({...expected,freshApiBootId:expected.previousApiBootId},{...selected,freshApiBootId:expected.previousApiBootId})).toThrow();
    expect(()=>matchRestoreReadiness(expected,Object.create(selected))).toThrow();
    let called=false;
    const forged={...selected};
    Object.defineProperty(forged,'actualHealth',{get(){called=true;return 'healthy';}});
    expect(()=>matchRestoreReadiness(expected,forged)).toThrow();
    expect(called).toBe(false);
  });
});
