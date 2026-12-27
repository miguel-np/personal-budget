import { expect,test } from 'vitest';
import { parseBackupStatus } from '../src/backup-creation.js';
const operationId='12345678-1234-4234-8234-123456789abc';
test('restore status cannot claim success without verified installation, safety archive and usable runtime',()=>{
  const complete={kind:'restore-full',operationId,phase:'complete',safetyArchive:'verified',restoredData:'installed_verified',runtime:'selection_required'};
  expect(parseBackupStatus({data:complete})).toEqual(complete);
  expect(parseBackupStatus({data:{...complete,runtime:'available'}})).toMatchObject({runtime:'available'});
  for(const patch of [{runtime:'unknown'},{safetyArchive:'unknown'},{restoredData:'unknown'},{archive:'verified'},{phase:'installing'},{kind:'backup'}]){
    expect(parseBackupStatus({data:{...complete,...patch}})).toBeUndefined();
  }
  expect(parseBackupStatus({data:{operationId,phase:'complete',archive:'verified',runtime:'available'}})).toEqual({operationId,phase:'complete',archive:'verified',runtime:'available'});
});

test('restore status accepts only the documented exact phase and outcome tuples',()=>{
  const phases=['locking','pausing','draining','stopping','safety-archiving','verifying-source','installing','restarting','resuming','complete','failed','unknown'];
  const allowed:Readonly<Record<string,readonly string[]>>={
    locking:['not-started/not-started/unknown'],pausing:['not-started/not-started/unknown'],
    draining:['not-started/not-started/unknown'],stopping:['not-started/not-started/unknown'],
    'safety-archiving':['unknown/not-started/unknown'],'verifying-source':['verified/not-started/unknown'],
    installing:['verified/unknown/unknown'],restarting:['verified/installed_verified/unknown'],
    resuming:['verified/installed_verified/unknown'],complete:['verified/installed_verified/available','verified/installed_verified/selection_required'],
    failed:['not-started/not-started/unknown','unknown/not-started/unknown','verified/not-started/unknown','verified/unknown/unknown','verified/installed_verified/unknown'],
  };
  const outcomes=['not-started','unknown','verified','installed_verified','unexpected'];
  for(const phase of phases){
    for(const safetyArchive of outcomes) for(const restoredData of outcomes) for(const runtime of ['unknown','available','selection_required','unexpected']){
      const value={kind:'restore-full',operationId,phase,safetyArchive,restoredData,runtime};
      const valid=allowed[phase]?.includes([safetyArchive,restoredData,runtime].join('/'))??false;
      expect(parseBackupStatus({data:value})).toEqual(valid?value:undefined);
    }
  }
});
