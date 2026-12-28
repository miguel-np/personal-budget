import { createHash } from 'node:crypto';
import { decodeApprovedRestoreRecord,validApprovedRestoreTransition } from './approved-restore-journal-record.js';

const unavailable=()=>Error('Unconfirmed restore reference transcript. Preserve all archives.');

/** Pure projection only. The caller must independently obtain these exact
 * canonical bytes from a positively retained physical history under the live
 * owner lease. Nothing in this parser authenticates history ownership or
 * grants retention, deletion, or restore authority. */
export function projectRestoreArchiveReferences(bytes:readonly string[]){
  if(bytes.length!==22)throw unavailable();
  const records=bytes.map(decodeApprovedRestoreRecord),first=records[0]!,last=records[21]!;
  if(first.phase!=='intent'||first.sequence!==0||last.phase!=='install-verified'||last.sequence!==21||
    records.some((record,index)=>record.sequence!==index||index>0&&!validApprovedRestoreTransition(records[index-1],record)))throw unavailable();
  const safety=last.safety;
  if(last.safetyStatus!=='verified'||!safety||safety.digest===null||safety.manifestHash===null||safety.sizeBytes===null)throw unavailable();
  const references=Object.freeze([
    Object.freeze({kind:'selected' as const,archiveName:last.selected.name,digest:last.selected.digest,manifestHash:last.selected.manifestHash,sizeBytes:last.selected.sizeBytes}),
    Object.freeze({kind:'mandatory-safety' as const,archiveName:safety.name,digest:safety.digest,manifestHash:safety.manifestHash,sizeBytes:safety.sizeBytes}),
  ]);
  return Object.freeze({operationId:last.operationId,imageId:last.imageId,platform:last.platform,
    transcriptHash:createHash('sha256').update(bytes.join('')).digest('hex'),installedRecordHash:createHash('sha256').update(bytes[21]!).digest('hex'),references});
}
