import {describe,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {verifiedAddedSelectionFixture} from '../../../scripts/owned-restore-selection-fixture.js';
function budget(name:string){return {fileId:randomUUID(),groupId:randomUUID(),name,deleted:false as const,encryptKeyId:null};}
const original=budget('Original'),added=budget('Second');
const echo=(row:ReturnType<typeof budget>)=>({cloudFileId:row.fileId,groupId:row.groupId,name:row.name,state:'remote',encryptKeyId:null});
const saved={cloudFileId:added.fileId,groupId:added.groupId,name:added.name,id:randomUUID()};
describe('Exact selection-required fixture seed readback',()=>{
  it('accepts precisely one new authenticated budget and its matching local receipt',()=>{
    expect(verifiedAddedSelectionFixture([original],[added,original],[echo(original),saved,echo(added)],added.name)).toEqual(added);
  });
  it.each([
    [[added],[echo(added),saved]],
    [[{...original,name:'changed'},added],[echo(original),echo(added),saved]],
    [[original,added,budget('unexpected')],[echo(original),echo(added),saved]],
    [[original,added],[echo(original),echo(added)]],
    [[original,added],[echo(original),echo(added),{...saved,cloudFileId:randomUUID()}]],
    [[original,added],[echo(original),echo(added),{...saved,id:'invalid'}]],
    [[original,added],[{...echo(original),id:randomUUID()},echo(added),saved]],
    [[original,added],[{...echo(original),encryptKeyId:'encrypted'},echo(added),saved]],
    [[original,added],[echo(original),echo(added),{...saved,encryptKeyId:'encrypted'}]],
    [[original,added],[echo(original),echo(added),saved,{...saved,id:randomUUID()}]],
    [[original,{...added,encryptKeyId:'encrypted'}],[echo(original),echo(added),saved]],
  ])('refuses changed previous inventory, missing or ambiguous receipt, or encrypted seed', (remote,local)=>{
    expect(()=>verifiedAddedSelectionFixture([original],remote,local,added.name)).toThrow();
  });
});
