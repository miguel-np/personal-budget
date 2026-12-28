import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BackupCreationError, type BackupCreation, type BackupMaintenanceReady, plainData, maintenanceDirectoriesSchema, maintenanceKeyIdentitySchema } from './backup-creation.js';
import type { BackupInventory } from './backup-inventory.js';
import { assertOwnedRestoreChildIpc, assertOwnedRestoreChildReview, type OwnedRestoreChildIpc } from './maintenance-restore-ipc.js';
import { restoreArchiveAuthenticationTimeoutMs } from './restore-review-deadlines.js';

const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u);
const fileIdentity=z.object({dev:decimal,ino:decimal,uid:decimal,gid:decimal,mode:decimal,nlink:z.literal('1'),size:decimal,mtimeNs:decimal,ctimeNs:decimal}).strict()
  .refine(x=>BigInt(x.ino)>0n&&BigInt(x.size)>0n&&(BigInt(x.mode)&0o170000n)===0o100000n&&(BigInt(x.mode)&0o477n)===0o400n);
const labelSchema=z.string().regex(/^personal-budget-\d{8}T\d{6}Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tar\.gz\.enc$/u);
const candidateSchema=z.object({label:labelSchema,archive:fileIdentity,sidecar:fileIdentity}).strict().refine(x=>x.archive.dev!==x.sidecar.dev||x.archive.ino!==x.sidecar.ino);
const createdAt=z.string().refine(x=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x);
const runtimeSchema=z.object({imageId:z.string().regex(/^sha256:[a-f0-9]{64}$/u),platform:z.enum(['linux/amd64','linux/arm64'])}).strict();
const authenticatedSchema=z.object({source:candidateSchema,createdAt,sizeBytes:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  schemaVersion:z.literal(4),verification:z.literal('authenticated_same_approved_runtime'),ciphertextDigest:hash,manifestDigest:hash,
  ...runtimeSchema.shape}).strict().refine(x=>BigInt(x.source.archive.size)===BigInt(x.sizeBytes));
type Candidate=z.infer<typeof candidateSchema>;
type Authenticated=z.infer<typeof authenticatedSchema>;
export interface BackupRestorationReservation {
  readonly kind:'restore-full';readonly operationId:string;
  readonly ownerBootId:string;readonly apiBootId:string;readonly contextKey:string;readonly expectedMovementContext:string;
  readonly runtimeFingerprint:string;readonly maintenanceFingerprint:string;
  readonly keyExpectation:BackupMaintenanceReady['filesystem']['keyExpectation'];
  readonly directories:BackupMaintenanceReady['filesystem']['directories'];
  readonly source:Authenticated;
  readonly safetyBackup:'required_verified_before_restore';
}
const restoreReservationSchema=z.object({
  kind:z.literal('restore-full'),operationId:uuid,ownerBootId:uuid,apiBootId:uuid,
  contextKey:hash,expectedMovementContext:hash,runtimeFingerprint:hash,maintenanceFingerprint:hash,
  keyExpectation:z.object({kind:z.literal('existing'),identity:maintenanceKeyIdentitySchema}).strict(),
  directories:maintenanceDirectoriesSchema,source:authenticatedSchema,
  safetyBackup:z.literal('required_verified_before_restore'),
}).strict();
type ParsedRestoreReservation=z.infer<typeof restoreReservationSchema>;
function exactPrivateFile(info:{mode:string;uid:string;gid:string},owner:{uid:string;gid:string}):boolean{
  return BigInt(info.mode)===0o100600n&&info.uid===owner.uid&&info.gid===owner.gid;
}
function canonicalLabelDate(label:string):boolean{
  const match=/^personal-budget-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-/u.exec(label);
  if(!match)return false;
  const stamp=match[1]+'-'+match[2]+'-'+match[3]+'T'+match[4]+':'+match[5]+':'+match[6]+'.000Z';
  return Number.isFinite(Date.parse(stamp))&&new Date(stamp).toISOString()===stamp;
}
export interface RestoreArchiveSelection { readonly label:string;readonly archiveSelectionId:string }
const selectionSchema=z.object({label:labelSchema,archiveSelectionId:uuid}).strict();
/** The only listing fields permitted on the inherited restore channel. */
export function parseRestoreArchiveSelections(input:unknown):readonly RestoreArchiveSelection[]{
  const invalid=()=>new Error('Invalid trusted restore selections.');
  if(!Array.isArray(input)||input.length>100||Reflect.ownKeys(input).length!==input.length+1)throw invalid();
  for(let i=0;i<input.length;i++){
    const field=Object.getOwnPropertyDescriptor(input,String(i));
    if(!field||!Object.hasOwn(field,'value')||!plainData(field.value))throw invalid();
  }
  const parsed=z.array(selectionSchema).max(100).safeParse(input);
  if(!parsed.success||parsed.data.some(row=>!canonicalLabelDate(row.label))||new Set(parsed.data.map(row=>row.label)).size!==parsed.data.length||
    new Set(parsed.data.map(row=>row.archiveSelectionId)).size!==parsed.data.length)throw invalid();
  return Object.freeze(parsed.data.map(row=>Object.freeze(row)));
}
function exactRestoreReservation(value:ParsedRestoreReservation):boolean{
  const {archive,sidecar,label}=value.source.source,key=value.keyExpectation.identity;
  return new Set([value.operationId,value.ownerBootId,value.apiBootId]).size===3&&
    value.contextKey!==value.expectedMovementContext&&canonicalLabelDate(label)&&
    exactPrivateFile(archive,value.directories.backups)&&exactPrivateFile(sidecar,value.directories.backups)&&
    exactPrivateFile(key,value.directories.hardened)&&BigInt(sidecar.size)<=4096n&&
    new Set([archive,sidecar,key].map(file=>file.dev+':'+file.ino)).size===3;
}
/** Strict wire-shape parser for the future distinct restore IPC. Parsing does
 * not establish owner authority, current consent, or any archive proof. No
 * production child or parent transport issues a restore reservation here. */
export function parseBackupRestorationReservation(input:unknown):BackupRestorationReservation{
  const error=()=>new Error('Invalid trusted restore reservation.');
  if(!plainData(input))throw error();
  const parsed=restoreReservationSchema.safeParse(input);
  if(!parsed.success||!exactRestoreReservation(parsed.data))throw error();
  return frozen(structuredClone(parsed.data));
}
/** Test-only in-process fixture. No real owner wiring or archive operation is enabled by this interface. */
export interface SyntheticBackupRestorationRuntime {
  readonly imageId:string;readonly platform:'linux/amd64'|'linux/arm64';
  readonly readCandidates:(labels:readonly string[])=>Promise<unknown>;
  readonly verifySource:(source:Candidate)=>Promise<unknown>;
  readonly afterResponse:(reservation:BackupRestorationReservation)=>void;
}
type Reason='ready'|'owner_unverified'|'budget_unavailable'|'key_unavailable'|'space_unavailable'|'maintenance_pending'|'inventory_unavailable'|'no_eligible_archive'|'unsupported';
interface Selection {readonly candidate:Candidate;readonly ready:BackupMaintenanceReady;readonly expires:number}
interface Review extends Selection {readonly operationId:string;readonly archiveSelectionId:string;readonly authenticated:Authenticated}
export interface RestorationCapability {readonly available:boolean;readonly reason:Reason;readonly selections:readonly {label:string;archiveSelectionId:string}[]}
export class RestorationError extends Error {
  constructor(readonly status:409|422|429|503,readonly code:string,message:string,readonly reason?:Reason){super(message);}
}
const unavailable=(reason:Reason='unsupported')=>new RestorationError(503,'RESTORE_UNAVAILABLE','No se puede comprobar que la restauración esté disponible. Conserva las copias.',reason);
const stale=()=>new RestorationError(409,'RESTORE_REVIEW_REQUIRED','La revisión ya no es válida. Comprueba las copias antes de volver a revisar.');
const rejected=()=>new RestorationError(422,'RESTORE_SOURCE_NOT_VERIFIED','No se ha podido verificar la copia seleccionada. No se ha iniciado la sustitución.');
const busy=()=>new RestorationError(409,'RESTORE_REVIEW_REQUIRED','Hay una operación pendiente de comprobar.','maintenance_pending');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const ttlSelection=300_000,ttlReview=120_000,maxSelections=100,maxReviews=128;
function sameReady(a:BackupMaintenanceReady,b:BackupMaintenanceReady):boolean{
  return equal(a.context,b.context)&&equal(a.authority,b.authority)&&equal(a.filesystem.directories,b.filesystem.directories)&&equal(a.filesystem.keyExpectation,b.filesystem.keyExpectation);
}
function availableLabels(inventory:BackupInventory):Map<string,number>{
  if(inventory.availability!=='available'||!inventory.complete||inventory.totalRecognized!==inventory.entries.length||
    inventory.otherCandidateCount!==0||inventory.entries.length>maxSelections)throw unavailable('inventory_unavailable');
  if(inventory.key!=='present_structurally')throw unavailable('key_unavailable');
  const labels=new Map<string,number>(),seen=new Set<string>();
  for(const entry of inventory.entries){
    if(!labelSchema.safeParse(entry.label).success||seen.has(entry.label)||!Number.isSafeInteger(entry.sizeBytes)||entry.sizeBytes<=0)throw unavailable('inventory_unavailable');
    seen.add(entry.label);
    if(entry.checksum==='present'&&entry.verification==='not_verified')labels.set(entry.label,entry.sizeBytes);
  }
  return labels;
}
function frozen<T>(value:T):T{
  if(value&&typeof value==='object'){for(const nested of Object.values(value))frozen(nested);Object.freeze(value);}
  return value;
}
function candidates(input:unknown):Candidate[]{
  if(!Array.isArray(input)||input.length>maxSelections||Reflect.ownKeys(input).length!==input.length+1)throw unavailable('inventory_unavailable');
  for(let i=0;i<input.length;i++){
    const field=Object.getOwnPropertyDescriptor(input,String(i));
    if(!field||!Object.hasOwn(field,'value')||!plainData(field.value))throw unavailable('inventory_unavailable');
  }
  const parsed=z.array(candidateSchema).max(maxSelections).safeParse(input);
  if(!parsed.success||new Set(parsed.data.map(x=>x.label)).size!==parsed.data.length)throw unavailable('inventory_unavailable');
  return parsed.data;
}
function ownedCandidate(row:Candidate,ready:BackupMaintenanceReady):boolean{
  const owner=ready.filesystem.directories.backups;
  return [row.archive,row.sidecar].every(info=>info.uid===owner.uid&&info.gid===owner.gid)&&BigInt(row.sidecar.size)<=4096n;
}
function withoutReady(reason:Reason):RestorationCapability{return{available:false,reason,selections:[]};}
export class BackupRestoration {
  private readonly selections=new Map<string,Selection>();
  private readonly reviews=new Map<string,Review>();
  private accepted:BackupRestorationReservation|null=null;
  private delivered=false;
  private readonly runtimeIdentity:unknown;
  constructor(private readonly creation:BackupCreation,private readonly runtime:SyntheticBackupRestorationRuntime){
    this.runtimeIdentity={imageId:runtime.imageId,platform:runtime.platform};
  }
  private sameRuntime():boolean{
    return runtimeSchema.safeParse(this.runtimeIdentity).success&&equal(this.runtimeIdentity,{imageId:this.runtime.imageId,platform:this.runtime.platform});
  }
  private async ready(expected?:string):Promise<BackupMaintenanceReady>{
    try{
      if(!this.sameRuntime())throw unavailable('owner_unverified');
      const value=await this.creation.readCurrent(expected);
      if(!this.sameRuntime())throw unavailable('owner_unverified');
      if(value.filesystem.key!=='existing'||value.filesystem.keyExpectation.kind!=='existing')throw unavailable('key_unavailable');
      return value;
    }catch(error){
      if(error instanceof BackupCreationError&&error.code==='MOVEMENT_CONTEXT_CHANGED')throw error;
      if(error instanceof BackupCreationError)throw unavailable(error.reason??'unsupported');
      throw error;
    }
  }
  private async candidateStillCurrent(candidate:Candidate):Promise<void>{
    const rows=candidates(await this.runtime.readCandidates([candidate.label]));
    if(rows.length!==1||!equal(rows[0],candidate))throw rejected();
  }
  private async authenticate(selection:Selection):Promise<Authenticated>{
    try{
      await this.candidateStillCurrent(selection.candidate);
      const raw=await this.runtime.verifySource(frozen(structuredClone(selection.candidate)));
      if(!plainData(raw))throw rejected();
      const parsed=authenticatedSchema.safeParse(raw);
      if(!parsed.success||!equal(parsed.data.source,selection.candidate)||!equal(this.runtimeIdentity,{imageId:parsed.data.imageId,platform:parsed.data.platform}))throw rejected();
      await this.candidateStillCurrent(selection.candidate);
      return parsed.data;
    }catch{throw rejected();}
  }
  async capability(inventory:BackupInventory):Promise<RestorationCapability>{
    if(this.creation.pending())return withoutReady('maintenance_pending');
    try{
      const labels=availableLabels(inventory);
      if(!labels.size)return withoutReady('no_eligible_archive');
      const before=await this.ready();
      const rows=candidates(await this.runtime.readCandidates([...labels.keys()]));
      if(rows.some(row=>!labels.has(row.label)||BigInt(row.archive.size)!==BigInt(labels.get(row.label)!)||!ownedCandidate(row,before)))throw unavailable('inventory_unavailable');
      if(!sameReady(before,await this.ready(before.context.movementContext))||this.creation.pending())return withoutReady('maintenance_pending');
      this.selections.clear();
      const selections=rows.map(candidate=>{
        const archiveSelectionId=randomUUID();
        this.selections.set(archiveSelectionId,{candidate,ready:before,expires:performance.now()+ttlSelection});
        return {label:candidate.label,archiveSelectionId};
      });
      return selections.length?{available:true,reason:'ready',selections}:withoutReady('no_eligible_archive');
    }catch(error){return withoutReady(error instanceof RestorationError?error.reason??'unsupported':'owner_unverified');}
  }
  async preview(expected:string,id:string){
    if(this.creation.pending())throw busy();
    const selection=this.selections.get(id);this.selections.delete(id);
    if(!selection||performance.now()>=selection.expires)throw stale();
    const before=await this.ready(expected);
    if(!sameReady(selection.ready,before))throw stale();
    const authenticated=await this.authenticate(selection);
    if(!sameReady(before,await this.ready(expected))||this.creation.pending()||performance.now()>=selection.expires)throw stale();
    for(const [token,review] of this.reviews)if(performance.now()>=review.expires)this.reviews.delete(token);
    if(this.reviews.size>=maxReviews)throw new RestorationError(429,'RESTORE_UNAVAILABLE','Hay demasiadas revisiones pendientes.');
    const operationId=randomUUID(),reviewToken=randomUUID();
    if(new Set([id,operationId,reviewToken]).size!==3||this.reviews.has(reviewToken))throw stale();
    this.reviews.set(reviewToken,{...selection,operationId,archiveSelectionId:id,authenticated,expires:performance.now()+ttlReview});
    return {operationId,reviewToken,expiresInSeconds:120,archiveSelectionId:id,scope:'replace_all_actual_and_personal_budget',
      source:{createdAt:authenticated.createdAt,sizeBytes:authenticated.sizeBytes,schemaVersion:4,verification:'authenticated_same_approved_runtime'},
      safetyBackup:'required_verified_before_restore',downtime:'local_api_and_actual'};
  }
  async reserve(expected:string,reviewToken:string):Promise<BackupRestorationReservation>{
    const review=this.reviews.get(reviewToken);this.reviews.delete(reviewToken);
    if(!review||performance.now()>=review.expires)throw stale();
    const holder=this.creation.acquireMaintenance();if(holder===null)throw busy();
    try{
      const before=await this.ready(expected);
      if(!sameReady(review.ready,before))throw stale();
      const authenticated=await this.authenticate(review);
      if(!equal(review.authenticated,authenticated)||!sameReady(before,await this.ready(expected))||performance.now()>=review.expires)throw stale();
      const boot=this.creation.bootIdentity();
      if(!uuid.safeParse(boot.ownerBootId).success||!uuid.safeParse(boot.apiBootId).success||new Set([boot.ownerBootId,boot.apiBootId,review.operationId]).size!==3)throw unavailable('owner_unverified');
      const reservation:BackupRestorationReservation=parseBackupRestorationReservation({kind:'restore-full',operationId:review.operationId,...boot,
        contextKey:before.context.key,expectedMovementContext:expected,runtimeFingerprint:before.authority.runtimeFingerprint,maintenanceFingerprint:before.authority.maintenanceFingerprint,
        keyExpectation:before.filesystem.keyExpectation,directories:before.filesystem.directories,source:authenticated,safetyBackup:'required_verified_before_restore'});
      this.creation.acceptMaintenance(holder);this.accepted=reservation;this.selections.clear();this.reviews.clear();
      return reservation;
    }finally{this.creation.finishMaintenance(holder);}
  }
  deliverAfterResponse(reservation:BackupRestorationReservation):void{
    if(this.accepted!==reservation||this.delivered)return;
    this.delivered=true;
    if(!this.creation.sameBoot()||!this.sameRuntime())return;
    try{this.runtime.afterResponse(reservation);}catch{/* terminal uncertain; no replay */}
  }
}

interface OwnedSelection {
  readonly label:string;readonly sizeBytes:number;readonly ready:BackupMaintenanceReady;readonly expires:number;
}
interface OwnedReview {
  readonly reservation:BackupRestorationReservation;readonly ready:BackupMaintenanceReady;readonly expires:number;
}
/** Dormant production-shaped controller. It only accepts the exact inherited
 * child transport registered by the owner handshake. Unlike the explicitly
 * test-only class above, it never creates, authenticates, or fabricates a
 * reservation: the parent did that under its owned lease. The parent must
 * independently redeem/recheck the source under a fresh lease after 202.
 * No launcher, trusted-runtime dependency or actual route attaches this yet. */
export class OwnedBackupRestoration {
  private readonly selections=new Map<string,OwnedSelection>();
  private readonly usedSelections=new Set<string>();
  private review:{readonly token:string;readonly value:OwnedReview}|undefined;
  private accepted:BackupRestorationReservation|null=null;
  private delivered=false;
  private busy=false;
  private readonly transport:OwnedRestoreChildIpc;

  constructor(private readonly creation:BackupCreation,transport:unknown){
    assertOwnedRestoreChildIpc(transport,creation.bootIdentity());
    this.transport=transport;
  }
  private expireUnusedReview(){
    if(!this.accepted&&this.review&&performance.now()>=this.review.value.expires)this.review=undefined;
  }
  private assertChild():void{
    if(!this.creation.sameBoot())throw unavailable('owner_unverified');
    try{assertOwnedRestoreChildIpc(this.transport,this.creation.bootIdentity());}
    catch{throw unavailable('owner_unverified');}
  }
  private assertPending(reservation:BackupRestorationReservation):void{
    this.assertChild();
    try{assertOwnedRestoreChildReview(this.transport,this.creation.bootIdentity(),reservation);}
    catch{throw stale();}
  }
  private async ready(expected?:string):Promise<BackupMaintenanceReady>{
    this.assertChild();
    try{
      const current=await this.creation.readCurrent(expected);
      this.assertChild();
      if(current.filesystem.key!=='existing'||current.filesystem.keyExpectation.kind!=='existing')throw unavailable('key_unavailable');
      return current;
    }catch(error){
      if(error instanceof BackupCreationError&&error.code==='MOVEMENT_CONTEXT_CHANGED')throw error;
      if(error instanceof BackupCreationError)throw unavailable(error.reason??'unsupported');
      throw error;
    }
  }
  private matches(reservation:BackupRestorationReservation,ready:BackupMaintenanceReady):boolean{
    const boot=this.creation.bootIdentity();
    return reservation.ownerBootId===boot.ownerBootId&&reservation.apiBootId===boot.apiBootId&&
      reservation.contextKey===ready.context.key&&reservation.expectedMovementContext===ready.context.movementContext&&
      reservation.runtimeFingerprint===ready.authority.runtimeFingerprint&&reservation.maintenanceFingerprint===ready.authority.maintenanceFingerprint&&
      equal(reservation.keyExpectation,ready.filesystem.keyExpectation)&&equal(reservation.directories,ready.filesystem.directories);
  }
  async capability(inventory:BackupInventory):Promise<RestorationCapability>{
    this.expireUnusedReview();
    if(this.creation.pending()||this.accepted||this.review||this.busy)return withoutReady('maintenance_pending');
    this.busy=true;this.selections.clear();
    try{
      const labels=availableLabels(inventory);
      if(!labels.size)return withoutReady('no_eligible_archive');
      if(this.usedSelections.size>=maxReviews)return withoutReady('maintenance_pending');
      const started=performance.now(),before=await this.ready();
      const raw=await this.transport.listSelections();
      if(raw===null)return withoutReady('maintenance_pending');
      const rows=parseRestoreArchiveSelections(raw);
      if(rows.some(row=>!labels.has(row.label)||this.usedSelections.has(row.archiveSelectionId)))throw unavailable('inventory_unavailable');
      if(!sameReady(before,await this.ready(before.context.movementContext))||this.creation.pending()||performance.now()>=started+ttlSelection)return withoutReady('maintenance_pending');
      for(const row of rows)this.selections.set(row.archiveSelectionId,{label:row.label,sizeBytes:labels.get(row.label)!,ready:before,expires:started+ttlSelection});
      return rows.length?{available:true,reason:'ready',selections:rows}:withoutReady('no_eligible_archive');
    }catch(error){return withoutReady(error instanceof RestorationError?error.reason??'unsupported':'owner_unverified');}
    finally{this.busy=false;}
  }
  private async authenticateSelection(selection:OwnedSelection,before:BackupMaintenanceReady,expected:string,id:string,operationId:string):Promise<OwnedReview>{
    const started=performance.now();
    let reservation:BackupRestorationReservation;
    try{reservation=await this.transport.review({kind:'restore-full',operationId,archiveSelectionId:id,
      contextKey:before.context.key,expectedMovementContext:expected});}
    catch{throw rejected();}
    const received=performance.now(),expires=received+ttlReview;
    if(received>=started+restoreArchiveAuthenticationTimeoutMs)throw stale();
    this.assertPending(reservation);
    if(reservation.operationId!==operationId||reservation.source.source.label!==selection.label||
      reservation.source.sizeBytes!==selection.sizeBytes||!this.matches(reservation,before))throw rejected();
    const after=await this.ready(expected);
    if(!sameReady(before,after)||!this.matches(reservation,after)||this.creation.pending()||
      performance.now()>=selection.expires||performance.now()>=expires)throw stale();
    this.assertPending(reservation);
    return {reservation,ready:before,expires};
  }
  async preview(expected:string,id:string){
    this.expireUnusedReview();
    if(this.creation.pending()||this.accepted||this.review||this.busy)throw busy();
    const selection=this.selections.get(id);this.selections.clear();
    if(!selection||performance.now()>=selection.expires||this.usedSelections.has(id)||this.usedSelections.size>=maxReviews)throw stale();
    this.usedSelections.add(id);this.busy=true;
    try{
      const before=await this.ready(expected);
      if(!sameReady(selection.ready,before))throw stale();
      const operationId=randomUUID(),reviewToken=randomUUID(),boot=this.creation.bootIdentity();
      if(new Set([id,operationId,reviewToken,boot.ownerBootId,boot.apiBootId]).size!==5)throw stale();
      const value=await this.authenticateSelection(selection,before,expected,id,operationId),{reservation}=value;
      this.review={token:reviewToken,value};
      return {operationId,reviewToken,expiresInSeconds:120,archiveSelectionId:id,scope:'replace_all_actual_and_personal_budget',
        source:{createdAt:reservation.source.createdAt,sizeBytes:reservation.source.sizeBytes,schemaVersion:4,verification:'authenticated_same_approved_runtime'},
        safetyBackup:'required_verified_before_restore',downtime:'local_api_and_actual'};
    }finally{this.busy=false;}
  }
  async reserve(expected:string,reviewToken:string):Promise<BackupRestorationReservation>{
    const current=this.review;
    // An unrelated nonce does not consume the exact pending review; its
    // valid attempted confirmation does, even if a later check fails.
    if(!current||current.token!==reviewToken)throw stale();
    this.review=undefined;
    const review=current.value;
    if(this.busy||this.creation.pending()||this.accepted||performance.now()>=review.expires)throw stale();
    const holder=this.creation.acquireMaintenance();if(holder===null)throw busy();
    try{
      this.assertPending(review.reservation);
      const before=await this.ready(expected);
      if(!sameReady(review.ready,before)||!this.matches(review.reservation,before)||performance.now()>=review.expires)throw stale();
      this.assertPending(review.reservation);
      this.creation.acceptMaintenance(holder);this.accepted=review.reservation;this.selections.clear();
      return review.reservation;
    }finally{this.creation.finishMaintenance(holder);}
  }
  deliverAfterResponse(reservation:BackupRestorationReservation):void{
    if(this.accepted!==reservation||this.delivered)return;
    this.delivered=true;
    try{this.assertPending(reservation);this.transport.afterResponse(reservation);}
    catch{/* terminal uncertain; no replay or gate release */}
  }
}
