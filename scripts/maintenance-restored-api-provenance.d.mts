import type {ActualRemoteBudgetRecord} from '@personal-budget/actual-adapter';
interface RestoreRootIdentity{readonly dev:string;readonly ino:string;readonly uid:string;readonly gid:string;readonly mode:string}
interface PrivateCacheMarkerEvidence{readonly name:string;readonly identity:RestoreRootIdentity&{readonly nlink:string;readonly size:string;readonly mtimeNs:string;readonly ctimeNs:string};readonly digest:string}
export interface RestoredOwnedChildGrant{
 readonly version:1;readonly kind:'restored-sdk-startup';readonly ownerBootId:string;readonly operationId:string;readonly previousApiBootId:string;readonly freshApiBootId:string;readonly previousContextKey:string;readonly previousMovementContext:string;
 readonly childPid:number;readonly parentPid:number;readonly installedRecordHash:string;readonly enrollmentRecordHash:string;readonly imageId:string;readonly platform:'linux/amd64'|'linux/arm64';readonly cacheIdentity:RestoreRootIdentity;readonly inventoryDigest:string;readonly inventory:readonly ActualRemoteBudgetRecord[];readonly probeDirectory:string;
 readonly historyDigest:string|null;readonly markers:readonly PrivateCacheMarkerEvidence[];readonly journalRecords:readonly PrivateCacheMarkerEvidence[];readonly lock:PrivateCacheMarkerEvidence;
}
export const restoredJournalNames:readonly string[];
export function parseRestoredOwnedChildGrant(input:unknown):RestoredOwnedChildGrant;
export function verifyRestoredOwnedChildProvenance(root:string,ownership:Readonly<{ownerBootId:string;bootId:string;privatePort:number}>,input:unknown):Promise<RestoredOwnedChildGrant>;
