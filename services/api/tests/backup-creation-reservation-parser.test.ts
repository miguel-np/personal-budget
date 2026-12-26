import { randomUUID } from 'node:crypto';
import { describe,expect,it } from 'vitest';
import { parseBackupCreationAuthority,parseBackupCreationReservation } from '../src/backup-creation.js';

const dir={dev:'1',ino:'2',uid:'1000',gid:'1000',mode:'16832'};
const valid=()=>({operationId:randomUUID(),ownerBootId:randomUUID(),apiBootId:randomUUID(),contextKey:'a'.repeat(64),expectedMovementContext:'b'.repeat(64),
  runtimeFingerprint:'c'.repeat(64),maintenanceFingerprint:'d'.repeat(64),key:'will_create',keyExpectation:{kind:'absent',empty:true,backupDirectory:{...dir}},
  directories:Object.fromEntries(['root','local','hardened','backups','actual','appState','legacy'].map(name=>[name,{...dir}]))});
describe('strict private maintenance IPC reservation',()=>{
  it('accepts and freezes exact metadata without retaining mutable input references',()=>{
    const input=valid(),parsed=parseBackupCreationReservation(input);
    expect(parsed).toEqual(input);expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.keyExpectation)).toBe(true);expect(Object.isFrozen(parsed.directories.backups)).toBe(true);
    input.directories.backups!.ino='999';expect(parsed.directories.backups.ino).toBe('2');
  });
  it('rejects unknown fields, wrong key pairing, mismatched directory, duplicate boots, and getter input without executing it',()=>{
    const input=valid();
    const invalid=[{...input,path:'/tmp/private'},{...input,key:'existing'},
      {...input,keyExpectation:{...input.keyExpectation,backupDirectory:{...dir,ino:'3'}}},
      {...input,apiBootId:input.ownerBootId},{...input,operationId:input.apiBootId},
      {...input,expectedMovementContext:input.contextKey},{...input,directories:{...input.directories,backups:{...dir,path:'/tmp/private'}}}];
    for(const item of invalid)expect(()=>parseBackupCreationReservation(item)).toThrow();
    let accessed=false;
    const getter=Object.defineProperty({...input},'ownerBootId',{enumerable:true,get(){accessed=true;return input.ownerBootId;}});
    expect(()=>parseBackupCreationReservation(getter)).toThrow();expect(accessed).toBe(false);
  });
  it('strictly parses owner authority without getter, raw path or unknown reason',()=>{
    const valid={available:true,reason:'ready',runtimeFingerprint:'a'.repeat(64),maintenanceFingerprint:'b'.repeat(64)};
    expect(parseBackupCreationAuthority(valid)).toEqual(valid);
    expect(()=>parseBackupCreationAuthority({...valid,path:'/tmp/private'})).toThrow();
    expect(()=>parseBackupCreationAuthority({available:false,reason:'not-a-reason'})).toThrow();
    let accessed=false;
    const getter=Object.defineProperty({...valid},'maintenanceFingerprint',{enumerable:true,get(){accessed=true;return valid.maintenanceFingerprint;}});
    expect(()=>parseBackupCreationAuthority(getter)).toThrow();expect(accessed).toBe(false);
  });
});
