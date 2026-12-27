import { expect, test } from 'vitest';
import { parseBackupInventory, restoreSelections } from '../src/backup-inventory.js';

const row = {
  label: 'personal-budget-20261226T120000Z-12345678-1234-4234-8234-123456789abc.tar.gz.enc',
  sizeBytes: 123, modifiedAt: '2026-12-26T12:15:00.000Z', checksum: 'present', verification: 'not_verified',
};
const base = {
  availability: 'available', complete: false, totalRecognized: 1, otherCandidateCount: 0,
  entries: [row], key: 'missing', operation: 'not_available_from_web',
};

test.each([
  { totalRecognized: 2001, entries: Array.from({ length: 100 }, (_, i) => ({ ...row, label: row.label.replace('123456789abc', String(i).padStart(12, '0')) })) },
  { otherCandidateCount: 2001 },
  { totalRecognized: 1, otherCandidateCount: 2000 },
  { totalRecognized: null, otherCandidateCount: 2000 },
  { key: 'unknown' },
])('rejects impossible bounded scan metadata: %j', patch => {
  expect(parseBackupInventory({ data: { ...base, ...patch } })).toBeNull();
});
test('retains a bounded incomplete result without claiming verification', () => {
  const valid = { ...base, totalRecognized: null, otherCandidateCount: 1999 };
  expect(parseBackupInventory({ data: valid })).toEqual(valid);
});

test('restore eligibility refuses incomplete, other candidates, missing key and untrusted selection',()=>{
  const selection={label:row.label,archiveSelectionId:'22345678-1234-4234-8234-123456789abc'};
  const data={...base,complete:true,key:'present_structurally',restoration:{available:true,reason:'ready',selections:[selection]}};
  expect(restoreSelections(parseBackupInventory({data}))).toEqual([selection]);
  for(const patch of [{complete:false},{key:'missing'},{otherCandidateCount:1},{entries:[{...row,checksum:'missing'}]}]){
    const parsed=parseBackupInventory({data:{...data,...patch}});
    expect(parsed?.entries).toHaveLength(1);
    expect(restoreSelections(parsed)).toEqual([]);
  }
  expect(parseBackupInventory({data:{...data,restoration:{...data.restoration,selections:[{...selection,path:'/private'}]}}})).toBeNull();
});
