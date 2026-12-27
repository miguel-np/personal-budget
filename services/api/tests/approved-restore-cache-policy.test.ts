import {describe,expect,it} from 'vitest';
import { matchRestoreCachePolicy } from '../../../scripts/approved-restore-cache-policy.js';

const hash=(digit:string)=>digit.repeat(64);
const identity=(ino:string)=>({dev:'42',ino,uid:'1000',gid:'1000',mode:'16832'});
const provenance={
  operationId:'11111111-1111-4111-8111-111111111111',
  installedRecordHash:hash('a'),retiredHistoryHash:hash('b'),
  imageId:'sha256:'+hash('c'),platform:'linux/amd64',
  legacy:identity('10'),appState:identity('11'),cache:identity('12'),
};
const marker={version:1,kind:'approved-restored-sdk-cache',cacheName:'sdk-cache-v1',selection:'explicit-only',...provenance};
const observed={marker,history:provenance,legacy:provenance.legacy,appState:provenance.appState,cache:provenance.cache};
describe('durable restored SDK cache policy (structural matching, no issuer)',()=>{
  it('does not migrate the ordinary existing installation merely because a legacy directory exists',()=>{
    expect(matchRestoreCachePolicy({marker:null,history:null,legacy:provenance.legacy,appState:provenance.appState,cache:null})).toEqual({kind:'ordinary-existing'});
  });
  it('matches exact retired restoration provenance and fixed private cache identity, always explicit selection on later ordinary startup',()=>{
    expect(matchRestoreCachePolicy(observed)).toEqual({kind:'restored-split',cacheName:'sdk-cache-v1',selection:'explicit-only'});
  });
  it.each([
    {marker:null}, {history:null},{cache:null},{cache:identity('13')},{legacy:identity('13')},{appState:identity('13')},
    {marker:{...marker,cacheName:'../other'}},{marker:{...marker,selection:'automatic'}},
    {marker:{...marker,imageId:'sha256:'+hash('f')}},{marker:{...marker,retiredHistoryHash:hash('f')}},
    {marker:{...marker,unknown:true}},{history:{...provenance,operationId:'22222222-2222-4222-8222-222222222222'}},
    {cache:{...provenance.cache,mode:'16877'}},{cache:{...provenance.cache,uid:'1001'}},
  ])('refuses mismatched, orphaned, replaced or malformed evidence: %j',patch=>{
    expect(()=>matchRestoreCachePolicy({...observed,...patch})).toThrow('not established');
  });
  it('never falls back to ordinary mode with orphan child or missing marker after retired restore',()=>{
    for(const input of [{...observed,marker:null,history:null},{...observed,marker:null,cache:null},{...observed,history:null,cache:null}])
      expect(()=>matchRestoreCachePolicy(input)).toThrow();
  });
  it('rejects same inode alias, foreign device, nonplain and accessor input',()=>{
    const same={...provenance,cache:provenance.legacy};
    expect(()=>matchRestoreCachePolicy({...observed,marker:{...marker,...same},history:same,cache:same.cache})).toThrow();
    const foreign={...provenance,cache:{...provenance.cache,dev:'43'}};
    expect(()=>matchRestoreCachePolicy({...observed,marker:{...marker,...foreign},history:foreign,cache:foreign.cache})).toThrow();
    let called=false;
    const forged={...observed};
    Object.defineProperty(forged,'marker',{get(){called=true;return marker;}});
    expect(()=>matchRestoreCachePolicy(forged)).toThrow();expect(called).toBe(false);
  });
});
