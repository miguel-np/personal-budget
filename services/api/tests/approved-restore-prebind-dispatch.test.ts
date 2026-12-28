import { beforeEach,describe,expect,it,vi } from 'vitest';
import type { ActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { prepareApprovedRestorePrebindDispatch } from '../../../scripts/approved-restore-prebind-dispatch.js';

const h=vi.hoisted(()=>{
  const tokens=Object.fromEntries(['journal','safety','nativeHelper','plan','stage','preservationProof','completionProof','enrollment','transition','startupMarker','admission','running','probe','inventoryMarker','prebindProof'].map(key=>[key,Object.freeze({key})]));
  const calls:{name:string;args:unknown[]}[]=[];
  let fail='';
  const action=(name:string,value?:unknown)=>vi.fn(async(...args:unknown[])=>{
    calls.push({name,args});
    if(name===fail)throw new Error('injected '+name);
    return value;
  });
  return {tokens,calls,action,failAt:(name:string)=>{fail=name;}};
});
vi.mock('../../../scripts/approved-restore-review.js',()=>({assertApprovedRestoreOperationAuthority:h.action('authority')}));
vi.mock('../../../scripts/restore-rename-helper.mjs',()=>({assertRestoreRenameCompilerPrerequisite:h.action('compiler'),prepareApprovedRestoreRenameHelper:h.action('nativeHelper',h.tokens.nativeHelper)}));
vi.mock('../../../scripts/approved-restore-journal.js',()=>({
  createApprovedRestoreJournal:h.action('journal',h.tokens.journal),planApprovedRestoreInstall:h.action('recordPlan'),
  recordApprovedRestoreStaged:h.action('recordStage'),beginApprovedRestoreSwitch:h.action('beginSwitch'),
}));
vi.mock('../../../scripts/actual-backup.js',()=>({publishApprovedRestoreSafety:h.action('safety',h.tokens.safety)}));
vi.mock('../../../scripts/approved-restore-install-plan.js',()=>({prepareApprovedRestoreInstallPlan:h.action('plan',h.tokens.plan)}));
vi.mock('../../../scripts/approved-restore-retained-stage.js',()=>({prepareApprovedRestoreStagedPlan:h.action('stage',h.tokens.stage)}));
vi.mock('../../../scripts/approved-restore-move-completion.js',()=>({runApprovedRestorePhysicalSwitch:h.action('physicalSwitch',{preservationProof:h.tokens.preservationProof,completionProof:h.tokens.completionProof})}));
vi.mock('../../../scripts/approved-restore-cache-enrollment.js',()=>({prepareApprovedRestoreCacheEnrollment:h.action('enrollment',h.tokens.enrollment)}));
vi.mock('../../../scripts/approved-restore-startup-transition.js',()=>({
  prepareApprovedRestoreStartupTransition:h.action('transition',h.tokens.transition),
}));
vi.mock('../../../scripts/approved-restore-startup-marker.js',()=>({prepareApprovedRestoreStartupMarker:h.action('startupMarker',h.tokens.startupMarker),prepareApprovedRestoreRestartAdmission:h.action('admission',h.tokens.admission)}));
vi.mock('../../../scripts/approved-restore-running-transition.js',()=>({executeApprovedRestoreContainerStart:h.action('running',h.tokens.running)}));
vi.mock('../../../scripts/approved-restore-inventory-probe.js',()=>({prepareApprovedRestoreInventoryProbe:h.action('probe',h.tokens.probe)}));
vi.mock('../../../scripts/approved-restore-inventory-marker.js',()=>({prepareApprovedRestoreInventoryMarker:h.action('inventoryMarker',h.tokens.inventoryMarker)}));
vi.mock('../../../scripts/approved-restore-api-prebind.js',()=>({prepareApprovedRestoreApiPrebind:h.action('prebindProof',h.tokens.prebindProof)}));

describe('fixed dormant prebind continuation with boundary doubles',()=>{
  const root='synthetic-root',lease={} as ActualRuntimeLockLease,permit=Object.freeze({});
  const order=['authority','compiler','journal','report:safety-archiving','safety','report:verifying-source','nativeHelper','plan','recordPlan','stage','recordStage','report:installing','beginSwitch','physicalSwitch','report:restarting','enrollment','transition','startupMarker','admission','running','probe','inventoryMarker','prebindProof'];
  beforeEach(()=>{h.calls.length=0;h.failAt('');});
  const report=async(phase:string)=>{h.calls.push({name:'report:'+phase,args:[]});};
  it('passes exact original root, lease, permit and all immutable receipts to immediate prebind',async()=>{
    const result=await prepareApprovedRestorePrebindDispatch(root,lease,permit,report);
    expect(h.calls.map(call=>call.name)).toEqual(order);
    for(const call of h.calls.filter(call=>!call.name.startsWith('report:')&&call.name!=='compiler')){
      expect(call.args[0]).toBe(root);expect(call.args[1]).toBe(lease);
    }
    const t=h.tokens;
    const scope=[root,lease,permit,t.journal,t.safety,t.stage,t.preservationProof,t.completionProof,t.enrollment,t.transition,t.startupMarker,t.admission,t.running,t.probe,t.inventoryMarker];
    expect(result.scope).toEqual(scope);expect(result.prebindProof).toBe(t.prebindProof);expect(result.nativeHelper).toBe(t.nativeHelper);
    expect(h.calls.at(-1)?.args).toEqual(scope);
    expect(h.calls.find(call=>call.name==='physicalSwitch')?.args).toEqual([root,lease,permit,t.journal,t.safety,t.stage,t.nativeHelper]);
  });
  it.each(['authority','safety','stage','physicalSwitch','running','probe'])('stops at %s failure with no later mutation or completion',async failure=>{
    h.failAt(failure);
    await expect(prepareApprovedRestorePrebindDispatch(root,lease,permit,report)).rejects.toThrow();
    expect(h.calls.map(call=>call.name)).toEqual(order.slice(0,order.indexOf(failure)+1));
  });
});
