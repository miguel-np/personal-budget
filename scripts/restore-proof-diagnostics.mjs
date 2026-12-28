import { AsyncLocalStorage } from 'node:async_hooks';

// Observation only, never a proof, fault injection, capability, or runtime
// deadline. The actual guarded published supervisor establishes this scope.
const contexts=new AsyncLocalStorage();
const steps=new Set(['review-preview','review-lease','review-lease-owner-before','review-lease-owner-after','review-owner','review-request-proof','review-inventory','review-ready-before','review-ready-after','review-ready-owner','review-ready-config','review-ready-intent','review-ready-runtime','review-ready-container','review-ready-health','review-ready-history','review-ready-filesystem','review-ready-owner-readback','review-archive','review-archive-describe','review-archive-cleanup-readback','review-archive-owner','review-archive-owner-readback','archive-inputs','archive-initial-scope','archive-ciphertext-copy','archive-copy-scope','archive-extract','archive-extract-authority','archive-source-readback','archive-runtime-readback','archive-final-scope','archive-scratch-cleanup','archive-describe-sources','archive-describe-readback','archive-describe-scope','restore-operation','restore-accept','accept-current-owner','accept-delivery','accept-ready','accept-reauthenticate','accept-pause','accept-pause-readback','accept-after-ready','accept-source-continuity','prebind-authority','prebind-compiler','prebind-journal','prebind-safety','prebind-native-helper','prebind-plan','prebind-record-plan','prebind-stage','prebind-record-stage','prebind-switch-intent','prebind-physical-switch','switch-preservation','switch-preservation-record','switch-move-prepare','switch-move-intent','switch-move-execute','switch-move-result','switch-move-release','switch-completion-prepare','switch-completion-record','switch-completion-readback','prebind-cache','prebind-transition','prebind-startup-marker','prebind-admission','prebind-actual-start','prebind-inventory-probe','prebind-inventory-marker','prebind-api','retire-launch-child','retire-topology','retire-ready','retire-markers','retire-history','retire-relocate','retire-record','retire-admission-proof','retire-probe-release','retire-helper-release','admit-fresh-child','admit-release-mount','admit-read-child','adopt-child','reattach-backup','reattach-restore','frontend-resume','frontend-status','failure-fence','failure-preservation','retention-observation']);
const metrics=new Set(['kernel-prerequisite','kernel-program','package-query','owner-lock','docker-command']);
const errorKinds=new Set(['Error','TypeError','RangeError','AbortError','TimeoutError','ZodError']);
const knownFailures=new Map([
  ['Exact owner package prerequisite changed. Preserve existing files.','owner-package-provenance'],
  ['Owned restore IPC unavailable.','review-ipc'],
  ['Private review scratch was not retired. Preserve existing files; further reviews are blocked pending reconciliation. No restore was attempted.','archive-scratch-retained'],
  ['Unconfirmed approved restore review. Preserve existing archives and data.','review-authority'],
  ['Owned local processes could not be verified.','owned-process-proof'],
  ['Runtime owner kernel guard is unconfirmed. Preserve existing files.','owner-kernel-guard'],
  ['Runtime lock identity changed or owner unconfirmed; preserve the lock and existing files.','owner-lock'],
  ['Unconfirmed approved full-restore journal. Preserve all existing files; no retry is authorized.','journal-authority'],
  ['Unconfirmed approved full-restore record. Preserve the journal and all copies.','journal-record'],
  ['Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.','archive-readback'],
  ['Exact approved restore install plan could not be established. Preserve all copies and current data.','install-plan'],
  ['Exact retained restore stage could not be established. Preserve all copies and current data.','retained-stage'],
  ['Private complete restore image did not match the physical install plan. Preserve current data and encrypted copies.','physical-stage'],
  ['Exact approved retained restore stage unavailable. Preserve existing copies and current data.','stage-scope'],
  ['Unconfirmed restore archive pair. Preserve the journal and all copies.','archive-pair'],
  ['Exact approved restore move authority unavailable. Preserve the journal and all roots; do not retry.','move-authority'],
  ['Exact physical restore move observation unavailable. Preserve all roots and journal; do not retry.','move-observation'],
  ['Exact approved native restore result unavailable. Preserve all roots, copies and journal; do not retry.','move-result'],
  ['Native restore helper is unconfirmed. Preserve files; no directory move is authorized.','native-helper'],
  ['Exact completed physical restore unavailable. Preserve the journal and all old roots; do not retry.','switch-completion'],
  ['Exact restored SDK cache enrollment unavailable; preserve all roots and copies.','cache-enrollment'],
  ['Exact restore cache transition unavailable. Preserve all roots and archives.','cache-topology'],
  ['Exact approved restore startup marker unavailable. Keep gates fenced; no retry is authorized.','startup-marker'],
  ['Exact restored Actual mount/process unavailable. Preserve all roots, keep gates fenced and do not retry.','mounted-actual'],
  ['Exact restored Actual running transition unavailable. Preserve all roots, keep gates fenced and do not retry.','running-actual'],
  ['Restored server inventory could not be verified; keep both gates fenced.','inventory-probe'],
  ['Exact restored API prebind unavailable; preserve all roots and keep both gates fenced.','api-prebind'],
  ['Exact full restore history retirement unavailable. Keep both gates fenced; preserve all files.','history-retirement'],
  ['Unconfirmed approved restore retirement. Preserve all existing data and archives.','retirement-dispatch'],
]);
const stages=new Set(['capability','preview','declined-confirmation','commit','unauth-status','poll','replay','shutdown','outer']);
const statuses=new Set([200,202,400,401,403,404,409,422,423,429,500,502,503,504]);
const codes=new Set(['RESTORE_UNAVAILABLE','RESTORE_REVIEW_REQUIRED','RESTORE_SOURCE_NOT_VERIFIED','MOVEMENT_CONTEXT_CHANGED','INVALID_REQUEST','NOT_CONFIGURED','BUDGET_NOT_SELECTED','MAINTENANCE_PENDING','UNAUTHORIZED','BACKUP_UNAVAILABLE']);
const maintenanceValues={phase:new Set(['locking','safety-archiving','verifying-source','installing','restarting','resuming','complete','failed','stopping','archiving','starting']),safetyArchive:new Set(['not-started','unknown','verified']),archive:new Set(['not-started','unknown','verified']),restoredData:new Set(['not-started','unknown','installed_verified']),runtime:new Set(['unknown','available','selection_required'])};
const boundedMs=value=>Number.isFinite(value)&&value>=0?Math.min(1_000_000_000,Math.round(value)):0;
export const restoreProofErrorKind=error=>error instanceof Error&&errorKinds.has(error.name)?error.name:'other';
function emit(context,event){try{context.sink(Object.freeze(event));}catch{/* evidence output must not affect the genuine proof */}}
function totals(context){return Object.fromEntries([...context.metrics].map(([key,value])=>[key,{...value}]));}
function changes(context,before){return Object.fromEntries([...context.metrics].flatMap(([name,value])=>{const previous=before[name]??{count:0,elapsedMs:0},count=value.count-previous.count,elapsedMs=value.elapsedMs-previous.elapsedMs;return count?[[name,{count,elapsedMs}]]:[];}));}
// Private to the acceptance process. Only distinct successful steps count,
// never polling, repeated metrics, or steps from a different operation.
const progress=new Map();
export function completedRestoreSteps(id){return progress.get(id)?.size??0;}
export async function trackRestoreOperation(id,action,sink){
  const completed=new Set();
  progress.set(id,completed);
  try{return await withRestoreProofDiagnostics(action,sink,completed);}
  finally{progress.delete(id);}
}
export function withRestoreProofDiagnostics(action,sink=event=>process.stderr.write('PB_RESTORE_PROOF_TRACE '+JSON.stringify(event)+'\n'),completed){
  return contexts.run({sink,metrics:new Map(),completed},action);
}
export function recordRestoreProofMetric(name,elapsedMs){
  const context=contexts.getStore();if(!context||!metrics.has(name))return;
  const value=context.metrics.get(name)??{count:0,elapsedMs:0};value.count++;value.elapsedMs+=boundedMs(elapsedMs);context.metrics.set(name,value);
}
export async function observeRestoreProofStep(step,action,move){
  const context=contexts.getStore();if(!context||!steps.has(step))return action();
  const ordinal=Number.isInteger(move)&&move>=1&&move<=6?{move}:{};
  const started=performance.now(),before=totals(context);emit(context,{step,...ordinal,edge:'start'});
  try{const result=await action();context.completed?.add(step+':'+(ordinal.move??0));emit(context,{step,...ordinal,edge:'done',elapsedMs:boundedMs(performance.now()-started),metrics:changes(context,before)});return result;}
  catch(error){emit(context,{step,...ordinal,edge:'failed',elapsedMs:boundedMs(performance.now()-started),metrics:changes(context,before),errorKind:restoreProofErrorKind(error),...(error instanceof Error&&knownFailures.has(error.message)?{reason:knownFailures.get(error.message)}:{})});throw error;}
}
export function restoreAcceptanceEvent(stage,response){
  const result={stage:stages.has(stage)?stage:'other'};
  if(!response)return result;
  result.httpStatus=statuses.has(response.status)?response.status:'other';
  if(response.body?.error)result.errorCode=codes.has(response.body.error.code)?response.body.error.code:'other';
  if(stage==='poll'&&response.body?.data&&typeof response.body.data==='object'){
    result.maintenance=Object.fromEntries(Object.entries(maintenanceValues).flatMap(([name,allowed])=>allowed.has(response.body.data[name])?[[name,response.body.data[name]]]:[]));
  }
  return result;
}

export function recordRestoreProofStatus(status){
  const context=contexts.getStore();if(!context)return;
  const safe=restoreAcceptanceEvent('poll',{status:200,body:{data:status}}).maintenance;
  emit(context,{step:'frontend-status',edge:'observation',maintenance:safe});
}
