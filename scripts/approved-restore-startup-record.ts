import {z} from 'zod';

const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u),positive=z.string().regex(/^[1-9][0-9]{0,30}$/u);
const identity=z.object({dev:decimal,ino:positive,uid:positive,gid:positive,mode:z.literal(String(0o40700))}).strict();
const base=z.object({operationId:uuid,ownerBootId:uuid,previousApiBootId:uuid,previousContextKey:hash,previousMovementContext:hash,
  installedRecordHash:hash,transcriptHash:hash,enrollmentIntentHash:hash,enrollmentCreatedHash:hash,containerId:hash,
  imageId:z.string().regex(/^sha256:[a-f0-9]{64}$/u),platform:z.enum(['linux/amd64','linux/arm64']),actualIdentity:identity,cacheIdentity:identity}).strict();
const phases=['startup-planned','actual-started','inventory-observed','api-started','fenced-ready'] as const;
const status=z.enum(['configured','budget_selection_required']);
const record=base.extend({version:z.literal(1),kind:z.literal('restore-full-startup'),sequence:z.number().int().min(0).max(5),
  phase:z.enum([...phases,'uncertain']),mountIdentity:identity.nullable(),inventoryHash:hash.nullable(),previousBudget:z.enum(['present','absent']).nullable(),
  freshApiBootId:uuid.nullable(),status:status.nullable(),contextKey:hash.nullable(),movementContext:hash.nullable()}).strict();
const event=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('actual-started'),mountIdentity:identity}).strict(),
  z.object({kind:z.literal('inventory-observed'),inventoryHash:hash,previousBudget:z.enum(['present','absent'])}).strict(),
  z.object({kind:z.literal('api-started'),freshApiBootId:uuid}).strict(),
  z.object({kind:z.literal('fenced-ready'),status,contextKey:hash.nullable(),movementContext:hash.nullable()}).strict(),
  z.object({kind:z.literal('uncertain')}).strict(),
]);
export type ApprovedRestoreStartupRecord=z.infer<typeof record>;
const unavailable=()=>Error('Unconfirmed approved restore startup transcript. Keep gates fenced and preserve all copies.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function fixedContext(r:ApprovedRestoreStartupRecord):boolean{
  const ids=[r.operationId,r.ownerBootId,r.previousApiBootId,...(r.freshApiBootId?[r.freshApiBootId]:[])];
  return new Set(ids).size===ids.length&&r.previousContextKey!==r.previousMovementContext&&
    new Set([r.installedRecordHash,r.transcriptHash,r.enrollmentIntentHash,r.enrollmentCreatedHash]).size===4&&
    r.actualIdentity.dev===r.cacheIdentity.dev&&r.actualIdentity.uid===r.cacheIdentity.uid&&r.actualIdentity.gid===r.cacheIdentity.gid&&r.actualIdentity.ino!==r.cacheIdentity.ino;
}
function correctSelection(r:ApprovedRestoreStartupRecord):boolean{
  if(r.previousBudget==='absent')return r.status==='budget_selection_required'&&r.contextKey===null&&r.movementContext===null;
  return r.previousBudget==='present'&&r.status==='configured'&&r.contextKey===r.previousContextKey&&r.movementContext!==null&&r.movementContext!==r.previousMovementContext&&r.movementContext!==r.previousContextKey;
}
function checked(input:unknown):ApprovedRestoreStartupRecord{
  const result=record.safeParse(input);if(!result.success)throw unavailable();const r=result.data;
  const reached=r.phase==='uncertain'?r.sequence-1:phases.indexOf(r.phase);
  if(reached<0||reached>4||(r.phase!=='uncertain'&&r.sequence!==reached)||!fixedContext(r))throw unavailable();
  if((reached>=1)!==Boolean(r.mountIdentity)||r.mountIdentity&&!equal(r.mountIdentity,r.actualIdentity))throw unavailable();
  if((reached>=2)!==Boolean(r.inventoryHash)||(reached>=2)!==Boolean(r.previousBudget)||(reached>=3)!==Boolean(r.freshApiBootId))throw unavailable();
  if(reached===4?!correctSelection(r):r.status!==null||r.contextKey!==null||r.movementContext!==null)throw unavailable();
  return r;
}
/** Private immutable grammar only. Actual installed/cache/owner and process
 * witnesses must be established separately by genuine opaque issuers. */
export function initialApprovedRestoreStartupRecord(input:unknown):ApprovedRestoreStartupRecord{
  const parsed=base.safeParse(input);if(!parsed.success)throw unavailable();
  return checked({...parsed.data,version:1,kind:'restore-full-startup',sequence:0,phase:'startup-planned',mountIdentity:null,inventoryHash:null,previousBudget:null,freshApiBootId:null,status:null,contextKey:null,movementContext:null});
}
export function nextApprovedRestoreStartupRecord(previous:unknown,input:unknown):ApprovedRestoreStartupRecord{
  const prior=checked(previous),parsed=event.safeParse(input);if(!parsed.success||prior.phase==='uncertain')throw unavailable();const action=parsed.data;
  const sequence=prior.sequence+1;
  if(action.kind==='uncertain')return checked({...prior,sequence,phase:'uncertain'});
  if(phases[sequence]!==action.kind)throw unavailable();
  switch(action.kind){
    case 'actual-started':return checked({...prior,sequence,phase:action.kind,mountIdentity:action.mountIdentity});
    case 'inventory-observed':return checked({...prior,sequence,phase:action.kind,inventoryHash:action.inventoryHash,previousBudget:action.previousBudget});
    case 'api-started':return checked({...prior,sequence,phase:action.kind,freshApiBootId:action.freshApiBootId});
    case 'fenced-ready':return checked({...prior,sequence,phase:action.kind,status:action.status,contextKey:action.contextKey,movementContext:action.movementContext});
  }
}
export function encodeApprovedRestoreStartupRecord(input:unknown):string{return JSON.stringify(checked(input))+'\n';}
export function decodeApprovedRestoreStartupRecord(bytes:string):ApprovedRestoreStartupRecord{
  let parsed:unknown;try{parsed=JSON.parse(bytes);}catch{throw unavailable();}
  const value=checked(parsed);if(encodeApprovedRestoreStartupRecord(value)!==bytes)throw unavailable();return value;
}
