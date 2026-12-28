import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RuntimeLock from '../../../scripts/actual-runtime-lock.mjs';
import type * as ArchiveWorkspace from '../../../scripts/canonical-archive-workspace.js';
import { prepareApprovedSelectedSourceReceipt, redeemApprovedSelectedSourceReceipt } from '../../../scripts/full-restore-preflight.js';

// Contract-only boundary doubles: the real receipt/one-use deadline manager
// sees stable owner and readback observations, never a production authority.
const h=vi.hoisted(()=>{
  const owner=Object.freeze({ownerBootId:'synthetic-owner'});
  const preview=Object.freeze({createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:64,appStatePartitions:1,scope:'all_actual_and_personal_budget'});
  const readback=Object.freeze({directories:[],files:[],digest:'a'.repeat(64),manifestHash:'b'.repeat(64),keyHash:'c'.repeat(64),runtime:{identity:'synthetic-runtime'},context:null});
  let advance=()=>{},drift=false;
  return {owner,preview,readback,setAdvance:(fn:()=>void)=>{advance=fn;},setDrift:(value:boolean)=>{drift=value;},
    authenticate:vi.fn(async(root:unknown,lease:unknown)=>{if(root===undefined||lease===undefined)throw Error('missing synthetic scope');advance();return {preview,readback:drift?{...readback,digest:'d'.repeat(64)}:readback};}),
    cleanup:vi.fn(async()=>undefined)};
});
vi.mock('../../../scripts/actual-runtime-lock.mjs',async original=>({...await original<typeof RuntimeLock>(),assertApprovedRuntimeOwnerLease:vi.fn(async()=>h.owner)}));
vi.mock('../../../scripts/canonical-restore-authentication.js',()=>({authenticate:h.authenticate}));
vi.mock('../../../scripts/canonical-archive-workspace.js',async original=>({...await original<typeof ArchiveWorkspace>(),verifyCompletedWorkspacesAfterCleanup:h.cleanup}));
const root='synthetic-deadline-root',owner='synthetic-owner',archive='synthetic-archive';
const oldLease=Object.freeze({old:true}),freshLease=Object.freeze({fresh:true});
beforeEach(()=>{vi.clearAllMocks();h.setAdvance(()=>undefined);h.setDrift(false);});
describe('one-use selected source reauthentication deadline',()=>{
  it('redeems a valid near-expiry receipt under the distinct fresh lease with its own 180s bounded authentication window',async()=>{
    const now=performance.now.bind(performance);let offset=0;
    const clock=vi.spyOn(performance,'now').mockImplementation(()=>now()+offset);
    try{
      const {receipt}=await prepareApprovedSelectedSourceReceipt(root,oldLease,owner,archive);
      offset=119_000;h.setAdvance(()=>{offset+=130_000;});
      const continuity=await redeemApprovedSelectedSourceReceipt(root,freshLease,owner,receipt);
      expect(Object.keys(continuity)).toEqual([]);expect(h.authenticate).toHaveBeenCalledTimes(2);
      expect(h.authenticate.mock.calls[0]?.[1]).toBe(oldLease);expect(h.authenticate.mock.calls[1]?.[1]).toBe(freshLease);
      await expect(redeemApprovedSelectedSourceReceipt(root,freshLease,owner,receipt)).rejects.toThrow();
      expect(h.authenticate).toHaveBeenCalledTimes(2);
    }finally{clock.mockRestore();}
  });
  it.each(['late-consent','late-verification','changed-source'] as const)('rejects %s and consumes only the exact attempted receipt',async mode=>{
    const now=performance.now.bind(performance);let offset=0;
    const clock=vi.spyOn(performance,'now').mockImplementation(()=>now()+offset);
    try{
      const {receipt}=await prepareApprovedSelectedSourceReceipt(root,oldLease,owner,archive);
      if(mode==='late-consent')offset=121_000;
      if(mode==='late-verification'){offset=119_000;h.setAdvance(()=>{offset+=181_000;});}
      if(mode==='changed-source')h.setDrift(true);
      await expect(redeemApprovedSelectedSourceReceipt(root,freshLease,owner,receipt)).rejects.toThrow();
      await expect(redeemApprovedSelectedSourceReceipt(root,freshLease,owner,receipt)).rejects.toThrow();
      expect(h.authenticate).toHaveBeenCalledTimes(mode==='late-consent'?1:2);
    }finally{clock.mockRestore();}
  });
});
