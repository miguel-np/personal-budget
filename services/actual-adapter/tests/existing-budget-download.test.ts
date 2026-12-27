import { describe, expect, it, vi } from 'vitest';
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActualApiContract, ActualBudgetFileRecord, ActualRemoteBudgetRecord } from '../src/actual-api-contract.js';
import { ActualBudgetAdapter } from '../src/actual-budget-adapter.js';
import { assertPristineDownloadCache } from '../src/existing-budget-download.js';

const a = { fileId:'11111111-1111-4111-8111-111111111111', groupId:'22222222-2222-4222-8222-222222222222', name:'Existing A', deleted:false, encryptKeyId:null };
const b = { fileId:'33333333-3333-4333-8333-333333333333', groupId:'44444444-4444-4444-8444-444444444444', name:'Existing B', deleted:false, encryptKeyId:null };
const selected = { cloudFileId:a.fileId, syncId:a.groupId, name:a.name };
const localId='55555555-5555-4555-8555-555555555555';
const echo = (row:ActualRemoteBudgetRecord):ActualBudgetFileRecord => ({cloudFileId:row.fileId,groupId:row.groupId,name:row.name,state:'remote',encryptKeyId:row.encryptKeyId??null});
async function fixture(operation: (adapter:ActualBudgetAdapter, api:ActualApiContract & {
  getBudgets:ReturnType<typeof vi.fn<()=>Promise<readonly ActualBudgetFileRecord[]>>>,
  getRemoteBudgets:ReturnType<typeof vi.fn<()=>Promise<readonly ActualRemoteBudgetRecord[]>>>,
  verifySingleUserServer:ReturnType<typeof vi.fn<()=>Promise<void>>>,
  downloadBudget:ReturnType<typeof vi.fn<(id:string)=>Promise<void>>>,
  getPreferences:ReturnType<typeof vi.fn<()=>Promise<{defaultCurrencyCode?:string}>>>,
  loadBudget:ReturnType<typeof vi.fn<(id:string)=>Promise<void>>>
}, setLocal:(rows:readonly ActualBudgetFileRecord[])=>void, dir:string) => Promise<void>) {
  // Windows may expose its temporary directory using a short or aliased
  // path. The adapter requires a positively canonical cache directory.
  const dir=await realpath(await mkdtemp(join(tmpdir(),'pb-existing-budget-test-')));
  let local:readonly ActualBudgetFileRecord[]=[];
  const api={
    init:vi.fn(async()=>{}), shutdown:vi.fn(async()=>{}), shutdownWithoutBudgetSync:vi.fn(async()=>{}),
    getBudgets:vi.fn(async():Promise<readonly ActualBudgetFileRecord[]>=>[...local,echo(a),echo(b)]),
    getRemoteBudgets:vi.fn(async():Promise<readonly ActualRemoteBudgetRecord[]>=>[a,b]),
    verifySingleUserServer:vi.fn(async()=>{}),
    downloadBudget:vi.fn(async(id:string)=>{
      expect(id).toBe(a.groupId);
      local=[{id:localId,...selected,groupId:a.groupId}];
      await mkdir(join(dir,localId));
      await writeFile(join(dir,localId,'db.sqlite'),'synthetic');
      await writeFile(join(dir,localId,'metadata.json'),'synthetic');
    }),
    loadBudget:vi.fn(async(id:string)=>{expect(id).toBe(localId)}),
    sync:vi.fn(async()=>{}), getAccounts:vi.fn(async()=>[]), getCategories:vi.fn(async()=>[]),
    getPreferences:vi.fn(async():Promise<{defaultCurrencyCode?:string}>=>({defaultCurrencyCode:'EUR'})),
    getTransactions:vi.fn(async()=>[]), importTransactions:vi.fn(async()=>({added:[],updated:[],errors:[]})),
  } satisfies ActualApiContract;
  const adapter=new ActualBudgetAdapter({serverURL:'http://127.0.0.1:5006',password:'synthetic',dataDir:dir},api);
  try { await operation(adapter,api,rows=>{local=rows},dir); }
  finally {await adapter.closeWithoutBudgetSync(); await rm(dir,{recursive:true,force:true});}
}

describe('isolated existing-budget download',()=>{
  it('accepts a canonical fixture but refuses the same cache through an aliased parent',async()=>{
    const root=await realpath(await mkdtemp(join(tmpdir(),'pb-existing-budget-alias-')));
    try {
      const target=join(root,'actual'),alias=join(root,'alias');
      await mkdir(target,{mode:0o700});
      await mkdir(join(target,'cache'),{mode:0o700});
      // A Windows junction needs no symlink privilege; POSIX uses a directory symlink.
      await symlink(target,alias,'junction');
      const throughAlias=join(alias,'cache');
      const canonical=await realpath(throughAlias);
      expect(canonical).toBe(join(target,'cache'));
      expect(canonical).not.toBe(throughAlias);
      await expect(assertPristineDownloadCache(throughAlias)).rejects.toBeDefined();
      await expect(assertPristineDownloadCache(canonical)).resolves.toBeUndefined();
    } finally {await rm(root,{recursive:true,force:true});}
  });
  it('lists only verified remote candidates, then downloads the explicitly selected identity and reads it back',()=>fixture(async(adapter,api)=>{
    await expect(adapter.inspectExistingBudgetCandidates()).resolves.toEqual([
      {...selected, encrypted:false},{cloudFileId:b.fileId,syncId:b.groupId,name:b.name,encrypted:false},
    ]);
    expect(api.downloadBudget).not.toHaveBeenCalled();
    await expect(adapter.downloadExistingBudget(selected)).resolves.toEqual({...selected,localId,currency:'EUR'});
    expect(api.downloadBudget).toHaveBeenCalledExactlyOnceWith(a.groupId);
  }));
  it('rejects an encrypted reclassification, stale name/group, missing authenticated inventory and contradictory echoes without download',()=>fixture(async(adapter,api)=>{
    for (const row of [{...a,encryptKeyId:'key'},{...a,name:'Changed'},{...a,groupId:b.groupId},{...a,deleted:true}]) {
      api.getRemoteBudgets.mockResolvedValueOnce([row,b]);
      await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    }
    api.verifySingleUserServer.mockRejectedValueOnce(new Error('private upstream'));
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    api.getBudgets.mockResolvedValueOnce([echo({...a,name:'Other'}),echo(b)]);
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    expect(api.downloadBudget).not.toHaveBeenCalled();
  }));
  it('reports encrypted existing inventory without implying it can be downloaded',()=>fixture(async(adapter,api)=>{
    const encrypted={...a,encryptKeyId:'key'};
    api.getRemoteBudgets.mockResolvedValueOnce([encrypted,b]);
    api.getBudgets.mockResolvedValueOnce([echo(encrypted),echo(b)]);
    await expect(adapter.inspectExistingBudgetCandidates()).resolves.toEqual([
      {...selected,encrypted:true},{cloudFileId:b.fileId,syncId:b.groupId,name:b.name,encrypted:false},
    ]);
    expect(api.downloadBudget).not.toHaveBeenCalled();
  }));
  it('rejects any local row or unknown file on disk, including same cloud ID with a different group, without overwrite',()=>fixture(async(adapter,api,setLocal,dir)=>{
    setLocal([{id:localId,name:a.name,cloudFileId:a.fileId,groupId:b.groupId}]);
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    setLocal([]);
    await writeFile(join(dir,'unknown'),'preserve');
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    expect(api.downloadBudget).not.toHaveBeenCalled();
  }));
  it('refuses success if SDK reports the wrong local identity or remote inventory changes after download',()=>fixture(async(adapter,api,setLocal)=>{
    api.downloadBudget.mockImplementationOnce(async()=>setLocal([{id:localId,name:a.name,cloudFileId:b.fileId,groupId:a.groupId}]));
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    expect(api.downloadBudget).toHaveBeenCalledTimes(1);
  }));
  it('rejects a changed authoritative identity after reading a valid downloaded ledger',()=>fixture(async(adapter,api)=>{
    api.getRemoteBudgets.mockResolvedValueOnce([a,b]).mockResolvedValueOnce([a,b]).mockResolvedValueOnce([{...a,encryptKeyId:'rotated'},b]);
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    expect(api.downloadBudget).toHaveBeenCalledOnce();
  }));
  it.each(['','eur','???'])('does not verify a ledger when its native currency is invalid: %s',currency=>fixture(async(adapter,api)=>{
    api.getPreferences.mockResolvedValueOnce({defaultCurrencyCode:currency});
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    expect(api.downloadBudget).toHaveBeenCalledOnce();
  }));
  it('preserves explicit unknown currency when both actual preference reads omit it',()=>fixture(async(adapter,api)=>{
    api.getPreferences.mockResolvedValue({});
    await expect(adapter.downloadExistingBudget(selected)).resolves.toEqual({...selected,localId,currency:null});
  }));
  it('rejects changed or unavailable preference readings rather than substituting a currency',()=>fixture(async(adapter,api)=>{
    api.getPreferences.mockResolvedValueOnce({defaultCurrencyCode:'EUR'}).mockResolvedValueOnce({defaultCurrencyCode:'USD'});
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    expect(api.downloadBudget).toHaveBeenCalledOnce();
  }));
  it('rejects extra cache artifacts even if the SDK inventory hides them',()=>fixture(async(adapter,_api,_setLocal,dir)=>{
    await adapter.downloadExistingBudget(selected);
    await writeFile(join(dir,'unknown-staged-orphan'),'preserve');
    await expect(adapter.verifyExistingLocalCandidate(selected)).rejects.toBeDefined();
  }));
  it('refuses a physical cache with an extra hardlinked ledger file',()=>fixture(async(adapter,_api,_setLocal,dir)=>{
    await adapter.downloadExistingBudget(selected);
    await link(join(dir,localId,'db.sqlite'),join(dir,localId,'other.sqlite'));
    await expect(adapter.verifyExistingLocalCandidate(selected)).rejects.toBeDefined();
  }));
  it('opens the exact local ID only after same-session physical and authenticated inventory proof',()=>fixture(async(adapter,api,_setLocal,dir)=>{
    const receipt=await adapter.downloadExistingBudget(selected);
    await adapter.closeWithoutBudgetSync();
    const local=new ActualBudgetAdapter({serverURL:'http://127.0.0.1:5006',password:'synthetic',dataDir:dir,budgetId:selected.syncId},api);
    try {
      await expect(local.verifyExistingBudgetReadback(receipt)).resolves.toEqual(receipt);
      expect(api.downloadBudget).toHaveBeenCalledTimes(1);
      expect(api.loadBudget).toHaveBeenCalledExactlyOnceWith(localId);
      expect(api.sync).toHaveBeenCalledOnce();
    } finally {await local.closeWithoutBudgetSync()}
  }));
  it('never falls back to remote download/load/sync if the exact local cache disappeared',()=>fixture(async(adapter,api,setLocal,dir)=>{
    const receipt=await adapter.downloadExistingBudget(selected);
    await adapter.closeWithoutBudgetSync();
    await rm(join(dir,localId),{recursive:true,force:true});setLocal([]);
    const local=new ActualBudgetAdapter({serverURL:'http://127.0.0.1:5006',password:'synthetic',dataDir:dir,budgetId:selected.syncId},api);
    try {
      await expect(local.verifyExistingBudgetReadback(receipt)).rejects.toBeDefined();
      expect(api.downloadBudget).toHaveBeenCalledTimes(1);
      expect(api.loadBudget).not.toHaveBeenCalled();expect(api.sync).not.toHaveBeenCalled();
    } finally {await local.closeWithoutBudgetSync()}
  }));
  it('rejects unknown nested cache artifacts without loading or syncing',()=>fixture(async(adapter,api,_setLocal,dir)=>{
    const receipt=await adapter.downloadExistingBudget(selected);
    await adapter.closeWithoutBudgetSync();
    await mkdir(join(dir,localId,'unknown'));
    await writeFile(join(dir,localId,'unknown','private-file'),'synthetic');
    const local=new ActualBudgetAdapter({serverURL:'http://127.0.0.1:5006',password:'synthetic',dataDir:dir,budgetId:selected.syncId},api);
    try {
      await expect(local.verifyExistingBudgetReadback(receipt)).rejects.toBeDefined();
      expect(api.downloadBudget).toHaveBeenCalledTimes(1);
      expect(api.loadBudget).not.toHaveBeenCalled();expect(api.sync).not.toHaveBeenCalled();
    } finally {await local.closeWithoutBudgetSync()}
  }));
  it('recognizes the pinned SDK internal cache archive shape but refuses nested links',()=>fixture(async(adapter,_api,_setLocal,dir)=>{
    const receipt=await adapter.downloadExistingBudget(selected);
    const archive=join(dir,localId,'backups');
    await mkdir(archive);
    await writeFile(join(archive,'2026-12-27_15-30-00.zip'),'synthetic content not opened');
    await expect(adapter.verifyExistingLocalCandidate(selected)).resolves.toMatchObject({localId:receipt.localId});
    await symlink(join(dir,localId,'db.sqlite'),join(archive,'2026-12-27_15-31-00.zip'));
    await expect(adapter.verifyExistingLocalCandidate(selected)).rejects.toBeDefined();
  }));
  it('refuses a replay if a downloaded local row already exists',()=>fixture(async(adapter,api)=>{
    await adapter.downloadExistingBudget(selected);
    await expect(adapter.downloadExistingBudget(selected)).rejects.toBeDefined();
    expect(api.downloadBudget).toHaveBeenCalledOnce();
  }));
});
