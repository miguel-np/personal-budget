import { BackupArchiveSelectionSchema, type BackupArchiveSelection } from './backup-archive-selection.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MaintenanceReservationGate } from './maintenance-reservation-gate.js';
import type { BackupCreationDirectories, BackupCreationFilesystem, BackupCreationReason, BackupKeyExpectation } from './backup-creation-filesystem.js';

const contextSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const uuidSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const unsigned = z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u);
const positive = z.string().regex(/^[1-9][0-9]{0,30}$/u);
const directoryIdentity = z.object({ dev: unsigned, ino: positive, uid: unsigned, gid: unsigned, mode: unsigned }).strict();
const fileIdentity = directoryIdentity.extend({ nlink: z.literal('1'), size: z.literal('32'), mtimeNs: unsigned, ctimeNs: unsigned });
const directories = z.object({
  root:directoryIdentity,local:directoryIdentity,hardened:directoryIdentity,backups:directoryIdentity,
  actual:directoryIdentity,appState:directoryIdentity,legacy:directoryIdentity,
}).strict();
// Keep the identity grammar shared; restore has a separate, existing-key-only reservation schema.
export { directories as maintenanceDirectoriesSchema, fileIdentity as maintenanceKeyIdentitySchema };
const unavailableReason = z.enum(['owner_unverified','budget_unavailable','key_unavailable','space_unavailable','maintenance_pending','unsupported']);
const unavailableSchema = z.object({available:z.literal(false),reason:unavailableReason}).strict();
const authoritySchema = z.union([unavailableSchema,z.object({available:z.literal(true),reason:z.literal('ready'),
  runtimeFingerprint:contextSchema,maintenanceFingerprint:contextSchema}).strict()]);
const filesystemSchema = z.union([unavailableSchema,z.object({available:z.literal(true),key:z.literal('existing'),
  keyExpectation:z.object({kind:z.literal('existing'),identity:fileIdentity}).strict(),directories,requiredBytes:positive}).strict(),
  z.object({available:z.literal(true),key:z.literal('will_create'),
    keyExpectation:z.object({kind:z.literal('absent'),empty:z.literal(true),backupDirectory:directoryIdentity}).strict(),directories,requiredBytes:positive}).strict()]);
const reservationSchema=z.object({
  operationId:uuidSchema,ownerBootId:uuidSchema,apiBootId:uuidSchema,contextKey:contextSchema,expectedMovementContext:contextSchema,
  runtimeFingerprint:contextSchema,maintenanceFingerprint:contextSchema,key:z.enum(['existing','will_create']),
  keyExpectation:z.union([z.object({kind:z.literal('existing'),identity:fileIdentity}).strict(),
    z.object({kind:z.literal('absent'),empty:z.literal(true),backupDirectory:directoryIdentity}).strict()]),directories,
  restore:BackupArchiveSelectionSchema.optional(),
}).strict().refine(value=>new Set([value.operationId,value.ownerBootId,value.apiBootId]).size===3&&
  value.contextKey!==value.expectedMovementContext&&(!value.restore||value.key==='existing')&&
  (value.key==='existing'?value.keyExpectation.kind==='existing':
    value.keyExpectation.kind==='absent'&&JSON.stringify(value.keyExpectation.backupDirectory)===JSON.stringify(value.directories.backups)));
const budgetSchema=z.object({key:contextSchema,movementContext:contextSchema}).strict().refine(value=>value.key!==value.movementContext);
const expiryMs=120_000,maxReviews=128;

export type BackupCreationAuthority = z.infer<typeof authoritySchema>;
export interface BackupCreationCapability { readonly available:boolean; readonly reason:BackupCreationReason }
export interface BackupCreationReservation {
  readonly operationId:string; readonly ownerBootId:string; readonly apiBootId:string;
  readonly contextKey:string; readonly expectedMovementContext:string;
  readonly runtimeFingerprint:string; readonly maintenanceFingerprint:string;
  readonly key:'existing'|'will_create'; readonly keyExpectation:BackupKeyExpectation;
  readonly directories:BackupCreationDirectories;
  readonly restore?:BackupArchiveSelection|undefined;
}
/** Internal owned-child integration only. Never parsed from API input or environment. */
export interface BackupCreationRuntime {
  readonly ownerBootId:string; readonly apiBootId:string;
  readonly readAuthority:()=>Promise<BackupCreationAuthority>;
  readonly readFilesystem:()=>Promise<BackupCreationFilesystem>;
  readonly restoreEnabled?:boolean;
  readonly deleteBackup?:(selection:BackupArchiveSelection)=>Promise<boolean>;
  /** Queue exactly one trusted parent delivery; do not await the parent draining this API. */
  readonly afterResponse:(reservation:BackupCreationReservation)=>void;
}
export interface BackupMaintenanceReady {
  readonly context:z.infer<typeof budgetSchema>;
  readonly authority:Extract<BackupCreationAuthority,{available:true}>;
  readonly filesystem:Extract<BackupCreationFilesystem,{available:true}>;
}
interface Review extends BackupMaintenanceReady {readonly operationId:string;readonly expires:number;readonly restore?:BackupArchiveSelection;}
export interface BackupCreationPreview {
  readonly operationId:string; readonly reviewToken:string; readonly expiresInSeconds:120;
  readonly scope:'all_actual_and_personal_budget'; readonly key:'existing'|'will_create';
  readonly downtime:'local_api_and_actual';
}

export class BackupCreationError extends Error {
  constructor(readonly status:409|503,readonly code:string,message:string,readonly reason?:BackupCreationReason){super(message);}
}
const changed=()=>new BackupCreationError(409,'MOVEMENT_CONTEXT_CHANGED','El presupuesto activo ha cambiado. Vuelve a revisar la copia antes de confirmar.');
const reviewRequired=()=>new BackupCreationError(409,'BACKUP_CREATION_REVIEW_REQUIRED','La revisión de la copia ya no es válida. Comprueba el estado antes de preparar otra.');
const busy=()=>new BackupCreationError(409,'BACKUP_CREATION_BUSY','Hay una solicitud de copia pendiente de comprobar. No se ha enviado otra.','maintenance_pending');
const unavailable=(reason:BackupCreationReason)=>new BackupCreationError(503,'BACKUP_CREATION_UNAVAILABLE','No se puede comprobar que la copia local esté disponible ahora. Conserva los archivos y revisa el estado.',reason);
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

export function plainData(value:unknown,depth=0):boolean {
  if(typeof value==='string'||typeof value==='boolean'||typeof value==='number'||value===null)return true;
  if(!value||typeof value!=='object'||Object.getPrototypeOf(value)!==Object.prototype||depth>5)return false;
  const keys=Reflect.ownKeys(value);
  if(keys.length>16||keys.some(key=>typeof key!=='string'))return false;
  const fields=Object.getOwnPropertyDescriptors(value);
  return keys.every(key=>typeof key==='string'&&Object.hasOwn(fields[key]??{},'value')&&plainData(fields[key]!.value,depth+1));
}
/** Shared exact non-accessor IPC parse; no raw invalid value is returned or logged. */
export function parseBackupCreationAuthority(input:unknown):BackupCreationAuthority {
  if(!plainData(input))throw new Error('Invalid trusted backup creation authority.');
  const result=authoritySchema.safeParse(input);
  if(!result.success)throw new Error('Invalid trusted backup creation authority.');
  return Object.freeze(result.data);
}
export function parseBackupCreationReservation(input:unknown):BackupCreationReservation {
  if(!plainData(input))throw new Error('Invalid trusted backup creation reservation.');
  const result=reservationSchema.safeParse(input);
  if(!result.success)throw new Error('Invalid trusted backup creation reservation.');
  return freezeReservation(result.data);
}
function freezeReservation(value:BackupCreationReservation):BackupCreationReservation {
  const snapshot=structuredClone(value);
  for(const item of Object.values(snapshot.directories))Object.freeze(item);
  Object.freeze(snapshot.directories);
  Object.freeze(snapshot.keyExpectation.kind==='existing'?snapshot.keyExpectation.identity:snapshot.keyExpectation.backupDirectory);
  Object.freeze(snapshot.keyExpectation);
  if(snapshot.restore)Object.freeze(snapshot.restore);
  return Object.freeze(snapshot);
}
function sameReview(before:Review,after:BackupMaintenanceReady):boolean {
  return equal(before.context,after.context)&&equal(before.authority,after.authority)&&
    before.filesystem.key===after.filesystem.key&&equal(before.filesystem.keyExpectation,after.filesystem.keyExpectation)&&
    equal(before.filesystem.directories,after.filesystem.directories);
}

/** One owner/API boot; no restoration or runtime action happens in this controller. */
export class BackupCreation {
  private readonly reviews=new Map<string,Review>();
  private accepted:BackupCreationReservation|null=null;
  private delivered=false;
  private readonly ownerBootId:string;
  private readonly apiBootId:string;
  constructor(private readonly runtime:BackupCreationRuntime,private readonly readBudget:()=>Promise<unknown>,private readonly gate=new MaintenanceReservationGate()){
    this.ownerBootId=runtime.ownerBootId;this.apiBootId=runtime.apiBootId;
  }
  sameBoot():boolean {
    return this.runtime.ownerBootId===this.ownerBootId&&this.runtime.apiBootId===this.apiBootId&&
      uuidSchema.safeParse(this.ownerBootId).success&&uuidSchema.safeParse(this.apiBootId).success&&this.ownerBootId!==this.apiBootId;
  }

  pending():boolean {return this.gate.pending();}
  bootIdentity(){return {ownerBootId:this.ownerBootId,apiBootId:this.apiBootId};}
  acquireMaintenance(){return this.gate.begin();}
  acceptMaintenance(holder:symbol){this.gate.accept(holder);}
  finishMaintenance(holder:symbol){this.gate.finish(holder);}
  private cleanReviews():void{
    const now=performance.now();
    for(const [token,review] of this.reviews)if(now>=review.expires)this.reviews.delete(token);
  }
  private async budget(expected?:string):Promise<z.infer<typeof budgetSchema>>{
    const parsed=budgetSchema.safeParse(await this.readBudget().catch(()=>null));
    if(!parsed.success)throw unavailable('budget_unavailable');
    if(expected!==undefined&&expected!==parsed.data.movementContext)throw changed();
    return parsed.data;
  }
  private async authority():Promise<Extract<BackupCreationAuthority,{available:true}>> {
    if(!this.sameBoot())throw unavailable('owner_unverified');
    let authority:BackupCreationAuthority;
    try{authority=parseBackupCreationAuthority(await this.runtime.readAuthority());}
    catch{throw unavailable('owner_unverified');}
    if(!this.sameBoot())throw unavailable('owner_unverified');
    if(!authority.available)throw unavailable(authority.reason);
    return authority;
  }
  async readCurrent(expected?:string):Promise<BackupMaintenanceReady>{
    const context=await this.budget(expected),authority=await this.authority();
    const rawFilesystem=await this.runtime.readFilesystem().catch(()=>null);
    if(!plainData(rawFilesystem))throw unavailable('unsupported');
    const filesystem=filesystemSchema.safeParse(rawFilesystem);
    if(!filesystem.success)throw unavailable('unsupported');
    if(!filesystem.data.available)throw unavailable(filesystem.data.reason);
    if(filesystem.data.keyExpectation.kind==='absent'&&!equal(filesystem.data.keyExpectation.backupDirectory,filesystem.data.directories.backups))throw unavailable('key_unavailable');
    const after=await this.budget(context.movementContext);
    if(!equal(context,after))throw changed();
    if(!equal(authority,await this.authority()))throw unavailable('owner_unverified');
    if(!equal(context,await this.budget(context.movementContext)))throw changed();
    return {context,authority,filesystem:filesystem.data};
  }
  async capability(expectedKey?:'existing'|'will_create'):Promise<BackupCreationCapability>{
    if(this.pending())return {available:false,reason:'maintenance_pending'};
    try{
      const current=await this.readCurrent();
      if(this.pending())return {available:false,reason:'maintenance_pending'};
      if(expectedKey!==undefined&&current.filesystem.key!==expectedKey)return {available:false,reason:'key_unavailable'};
      return {available:true,reason:'ready'};
    }
    catch(error){return{available:false,reason:error instanceof BackupCreationError?error.reason??'budget_unavailable':'unsupported'};}
  }
  async preview(expectedMovementContext:string,restore?:BackupArchiveSelection):Promise<BackupCreationPreview>{
    if(this.pending())throw busy();
    const ready=await this.readCurrent(expectedMovementContext);
    if(restore&&(!this.runtime.restoreEnabled||ready.filesystem.key!=='existing'))throw unavailable('unsupported');
    if(this.pending())throw busy();
    this.cleanReviews();
    if(this.reviews.size>=maxReviews)throw busy();
    const operationId=randomUUID(),reviewToken=randomUUID();
    if(operationId===reviewToken||this.reviews.has(reviewToken)||[...this.reviews.values()].some(review=>review.operationId===operationId))throw busy();
    this.reviews.set(reviewToken,{...ready,operationId,expires:performance.now()+expiryMs,...(restore?{restore}:{})});
    return {operationId,reviewToken,expiresInSeconds:120,scope:'all_actual_and_personal_budget',key:ready.filesystem.key,downtime:'local_api_and_actual'};
  }
  async reserve(expectedMovementContext:string,reviewToken:string,restore=false):Promise<BackupCreationReservation>{
    const review=this.reviews.get(reviewToken);
    this.reviews.delete(reviewToken); // Consume every attempted confirmation; never replay a stale review.
    if(this.pending())throw busy();
    if(!review||Boolean(review.restore)!==restore||performance.now()>=review.expires)throw reviewRequired();
    if(review.context.movementContext!==expectedMovementContext)throw changed();
    const holder=this.acquireMaintenance(); // Acquired synchronously before any awaited readiness check.
    if(holder===null)throw busy();
    try{
      const current=await this.readCurrent(expectedMovementContext);
      if(performance.now()>=review.expires||!sameReview(review,current))throw reviewRequired();
      const reservation=parseBackupCreationReservation({operationId:review.operationId,ownerBootId:this.ownerBootId,apiBootId:this.apiBootId,
        contextKey:current.context.key,expectedMovementContext:current.context.movementContext,
        runtimeFingerprint:current.authority.runtimeFingerprint,maintenanceFingerprint:current.authority.maintenanceFingerprint,
        key:current.filesystem.key,keyExpectation:current.filesystem.keyExpectation,directories:current.filesystem.directories,
        ...(review.restore?{restore:review.restore}:{})});
      this.acceptMaintenance(holder);
      this.accepted=reservation;this.reviews.clear();
      return reservation;
    }finally{this.finishMaintenance(holder);}
  }
  deliverAfterResponse(reservation:BackupCreationReservation):void{
    if(this.accepted!==reservation||this.delivered)return;
    this.delivered=true;
    if(!this.sameBoot())return;
    // A thrown or lost trusted delivery is deliberately not retried. Only
    // the parent's independently reconciled status/new boot can allow more.
    try{this.runtime.afterResponse(reservation);}catch{/* terminal uncertain */}
  }
}
