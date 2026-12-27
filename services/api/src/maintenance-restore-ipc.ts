import { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { parseBackupRestorationReservation, parseRestoreArchiveSelections, type BackupRestorationReservation, type RestoreArchiveSelection } from './backup-restoration.js';
import { restoreArchiveAuthenticationTimeoutMs } from './restore-review-deadlines.js';

const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const restoreReview=z.object({kind:z.literal('restore-full'),operationId:uuid,archiveSelectionId:uuid,
  contextKey:hash,expectedMovementContext:hash}).strict()
  .refine(value=>value.operationId!==value.archiveSelectionId&&value.contextKey!==value.expectedMovementContext);
export type RestoreIpcReview=z.infer<typeof restoreReview>;
interface Identity {readonly ownerBootId:string;readonly apiBootId:string}
const unavailable=()=>Error('Owned restore IPC unavailable.');
const waitMs=5_000,reviewTtlMs=120_000,maxReviews=128;
const prefix='owned-api-restore-';
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

function plainRecord(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
  return Boolean(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype&&
    Reflect.ownKeys(value).length===keys.length&&keys.every(key=>Object.hasOwn(Object.getOwnPropertyDescriptor(value,key)??{},'value')));
}
function identity(options:Identity):Identity{
  if(!uuid.safeParse(options.ownerBootId).success||!uuid.safeParse(options.apiBootId).success||options.ownerBootId===options.apiBootId)throw unavailable();
  return Object.freeze({ownerBootId:options.ownerBootId,apiBootId:options.apiBootId});
}
function isRestoreMessage(value:unknown):boolean{
  return Boolean(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype&&
    typeof Object.getOwnPropertyDescriptor(value,'kind')?.value==='string'&&Object.getOwnPropertyDescriptor(value,'kind')!.value.startsWith(prefix));
}
function message(value:unknown,ids:Identity,kind:string,fields:readonly string[]):value is Record<string,unknown>{
  return plainRecord(value,['version','kind','ownerBootId','apiBootId',...fields])&&value.version===1&&value.kind===prefix+kind&&
    value.ownerBootId===ids.ownerBootId&&value.apiBootId===ids.apiBootId;
}
function envelope(ids:Identity,kind:string,fields:object){
  return{version:1,kind:prefix+kind,...ids,...fields};
}
function active(child:ChildProcess):boolean{return child instanceof ChildProcess&&child.connected&&child.exitCode===null&&child.signalCode===null;}
function sendParent(child:ChildProcess,value:object):Promise<void>{
  if(!active(child))return Promise.reject(unavailable());
  return new Promise((resolve,reject)=>{try{child.send(value,error=>error?reject(unavailable()):resolve());}catch{reject(unavailable());}});
}
function sendChild(value:object):Promise<void>{
  if(!process.connected||typeof process.send!=='function')return Promise.reject(unavailable());
  return new Promise((resolve,reject)=>{try{process.send!(value,error=>error?reject(unavailable()):resolve());}catch{reject(unavailable());}});
}
function parseReview(input:unknown,ids:Identity):RestoreIpcReview{
  if(!plainRecord(input,['kind','operationId','archiveSelectionId','contextKey','expectedMovementContext']))throw unavailable();
  const parsed=restoreReview.parse(input);
  if(new Set([parsed.operationId,parsed.archiveSelectionId,ids.ownerBootId,ids.apiBootId]).size!==4)throw unavailable();
  return Object.freeze(parsed);
}
function nonce(value:unknown,ids:Identity,review?:RestoreIpcReview):value is string{
  return typeof value==='string'&&uuid.safeParse(value).success&&value!==ids.ownerBootId&&value!==ids.apiBootId&&
    (!review||value!==review.operationId&&value!==review.archiveSelectionId);
}
function checkedReservation(input:unknown,ids:Identity,review:RestoreIpcReview):BackupRestorationReservation{
  const result=parseBackupRestorationReservation(input);
  if(result.ownerBootId!==ids.ownerBootId||result.apiBootId!==ids.apiBootId||result.operationId!==review.operationId||
    result.contextKey!==review.contextKey||result.expectedMovementContext!==review.expectedMovementContext)throw unavailable();
  return result;
}
interface Reviewed {readonly requestId:string;readonly review:RestoreIpcReview;readonly reservation:BackupRestorationReservation;readonly expires:number}
interface Pending {readonly requestId:string;readonly review:RestoreIpcReview;readonly expires:number;readonly resolve:(reservation:BackupRestorationReservation)=>void;
  readonly reject:(error:Error)=>void;readonly timer:ReturnType<typeof setTimeout>}
interface PendingList{readonly requestId:string;readonly resolve:(rows:readonly RestoreArchiveSelection[]|null)=>void;readonly reject:(error:Error)=>void;readonly timer:ReturnType<typeof setTimeout>}
type State='inert'|'enabling'|'enabled'|'listing'|'reviewing'|'reviewed'|'accepted'|'closed';
function checkedSelections(input:unknown,ids:Identity,requestId:string){
  const rows=parseRestoreArchiveSelections(input);
  if(rows.some(row=>!nonce(row.archiveSelectionId,ids)||row.archiveSelectionId===requestId))throw unavailable();
  return rows;
}

interface ChildBinding {readonly ids:Identity;readonly live:()=>boolean;readonly current:(reservation:BackupRestorationReservation)=>boolean}
const ownedRestoreChildren=new WeakMap<object,ChildBinding>();
export type OwnedRestoreChildIpc=ReturnType<typeof createOwnedRestoreChildIpc>;
/** Internal exact inherited object/boot identity, not a constructor from external fields.
 * An inert transport may be registered later; no review/list is available until enabled. */
export function assertOwnedRestoreChildIpc(value:unknown,ids:Identity):asserts value is OwnedRestoreChildIpc{
  const binding=value&&typeof value==='object'?ownedRestoreChildren.get(value):undefined;
  if(!binding||!binding.live()||!equal(binding.ids,identity(ids)))throw unavailable();
}
/** The exact pending response from the parent must still be held, unexpired,
 * and available for its single after-response delivery. */
export function assertOwnedRestoreChildReview(value:unknown,ids:Identity,reservation:BackupRestorationReservation):void{
  assertOwnedRestoreChildIpc(value,ids);
  if(!ownedRestoreChildren.get(value)?.current(reservation))throw unavailable();
}

/** Dormant inherited-process transport. No launcher or API route attaches it.
 * One outstanding review/response and one eventual reservation per bridge.
 * Neither a transport handshake nor a parsed message is restore authority. */
export function createOwnedRestoreChildIpc(options:Identity){
  const ids=identity(options);
  if(!process.connected||typeof process.send!=='function')throw unavailable();
  const usedReviews=new Set<string>();
  let state:State='inert',pending:Pending|undefined,reviewed:Reviewed|undefined,listing:PendingList|undefined;
  function close(){
    state='closed';reviewed=undefined;
    if(pending){clearTimeout(pending.timer);pending.reject(unavailable());pending=undefined;}
    if(listing){clearTimeout(listing.timer);listing.reject(unavailable());listing=undefined;}
    process.off('message',onMessage);process.off('disconnect',close);
  }
  function handleReview(value:unknown){
    if(state!=='reviewing'||!pending||!message(value,ids,'review-result',['requestId','reservation'])||value.requestId!==pending.requestId||performance.now()>=pending.expires)throw unavailable();
    // A terminal negative response has no reservation or retry authority.
    if(value.reservation===null)throw unavailable();
    const reservation=checkedReservation(value.reservation,ids,pending.review);
    const current=pending;pending=undefined;clearTimeout(current.timer);
    reviewed={requestId:current.requestId,review:current.review,reservation,expires:performance.now()+reviewTtlMs};
    state='reviewed';current.resolve(reservation);
  }
  function receiveList(value:unknown){
    if(state!=='listing'||!listing||!message(value,ids,'list-result',['requestId','selections'])||value.requestId!==listing.requestId)throw unavailable();
    const rows=value.selections===null?null:checkedSelections(value.selections,ids,listing.requestId);
    const current=listing;listing=undefined;clearTimeout(current.timer);state='enabled';current.resolve(rows);
  }
  function onMessage(value:unknown,socket:unknown){
    if(socket||state==='closed'||!isRestoreMessage(value))return;
    try{
      if(state==='inert'&&message(value,ids,'enable',['requestId'])&&nonce(value.requestId,ids)){
        state='enabled';
        void sendChild(envelope(ids,'enabled',{requestId:value.requestId})).catch(close);
        return;
      }
      if(state==='listing'){receiveList(value);return;}
      handleReview(value);
    }catch{close();}
  }
  async function listSelections():Promise<readonly RestoreArchiveSelection[]|null>{
    if(state==='reviewed'&&reviewed&&performance.now()>=reviewed.expires){reviewed=undefined;state='enabled';}
    if(state!=='enabled'||!process.connected)return null;
    const requestId=randomUUID();if(!nonce(requestId,ids))throw unavailable();
    state='listing';
    const promise=new Promise<readonly RestoreArchiveSelection[]|null>((resolve,reject)=>{listing={requestId,resolve,reject,timer:setTimeout(close,waitMs)};});
    void sendChild(envelope(ids,'list-request',{requestId})).catch(close);
    return promise;
  }
  async function review(input:unknown):Promise<BackupRestorationReservation>{
    if(state==='reviewed'&&reviewed&&performance.now()>=reviewed.expires){reviewed=undefined;state='enabled';}
    if(state!=='enabled'||!process.connected)throw unavailable();
    const parsed=parseReview(input,ids),requestId=randomUUID();
    if(!nonce(requestId,ids,parsed)||usedReviews.size>=maxReviews*2||usedReviews.has(parsed.operationId)||usedReviews.has(parsed.archiveSelectionId))throw unavailable();
    usedReviews.add(parsed.operationId);usedReviews.add(parsed.archiveSelectionId);
    state='reviewing';
    const promise=new Promise<BackupRestorationReservation>((resolve,reject)=>{
      pending={requestId,review:parsed,expires:performance.now()+restoreArchiveAuthenticationTimeoutMs,resolve,reject,timer:setTimeout(close,restoreArchiveAuthenticationTimeoutMs)};
    });
    void sendChild(envelope(ids,'review-request',{requestId,review:parsed})).catch(close);
    return promise;
  }
  /** Future API onResponse hook only, after its separate user consent checks. */
  function afterResponse(input:unknown):void{
    if(state!=='reviewed'||!reviewed)return;
    const source=reviewed;reviewed=undefined;state='accepted';
    try{
      const reservation=checkedReservation(input,ids,source.review);
      if(performance.now()>=source.expires||!equal(source.reservation,reservation))throw unavailable();
      void sendChild(envelope(ids,'reservation',{requestId:source.requestId,reservation})).catch(close);
    }catch{close();}
  }
  process.on('message',onMessage);process.once('disconnect',close);
  const control=Object.freeze({listSelections,review,afterResponse,close});
  ownedRestoreChildren.set(control,{ids,live:()=>state!=='closed'&&process.connected===true,
    current:reservation=>state==='reviewed'&&reviewed?.reservation===reservation&&performance.now()<reviewed.expires});
  return control;
}

declare const requestBrand:unique symbol;
declare const deliveryBrand:unique symbol;
export interface OwnedRestoreReviewRequestProof{readonly [requestBrand]:true}
export interface OwnedRestoreReservationDeliveryProof{readonly [deliveryBrand]:true}
interface RequestBinding {readonly child:ChildProcess;readonly ids:Identity;readonly review:RestoreIpcReview;readonly requestId:string;readonly expires:number;readonly live:()=>boolean}
interface DeliveryBinding extends RequestBinding {readonly reservation:BackupRestorationReservation}
const requestProofs=new WeakMap<object,RequestBinding>();
const deliveryProofs=new WeakMap<object,DeliveryBinding>();
function validProof(binding:RequestBinding|undefined,child:ChildProcess,ids:Identity,review:RestoreIpcReview):boolean{
  return Boolean(binding&&binding.child===child&&active(child)&&equal(binding.ids,identity(ids))&&
    binding.review===review&&binding.live()&&performance.now()<binding.expires);
}
/** Parent-internal single-use delivery evidence, not owner or user authority. */
export function consumeOwnedRestoreReviewRequest(child:ChildProcess,ids:Identity,review:RestoreIpcReview,proof:unknown):void{
  const binding=proof&&typeof proof==='object'?requestProofs.get(proof):undefined;
  if(!binding)throw unavailable();
  requestProofs.delete(proof as object);
  if(!validProof(binding,child,ids,review))throw unavailable();
}
export function consumeOwnedRestoreReservationDelivery(child:ChildProcess,ids:Identity,reservation:BackupRestorationReservation,review:RestoreIpcReview,proof:unknown):void{
  const binding=proof&&typeof proof==='object'?deliveryProofs.get(proof):undefined;
  if(!binding)throw unavailable();
  deliveryProofs.delete(proof as object);
  if(binding.reservation!==reservation||!validProof(binding,child,ids,review))throw unavailable();
}

export interface OwnedRestoreParentCallbacks {
  readonly listSelections:()=>Promise<readonly RestoreArchiveSelection[]>;
  /** Future actual parent must independently prove current context and source;
   * this callback alone is not consent or permission to mutate a budget. */
  readonly prepareReview:(review:RestoreIpcReview,proof:OwnedRestoreReviewRequestProof)=>Promise<BackupRestorationReservation>;
  readonly afterReservation:(reservation:BackupRestorationReservation,review:RestoreIpcReview,proof:OwnedRestoreReservationDeliveryProof)=>void;
}
type ParentOptions=Identity&Omit<OwnedRestoreParentCallbacks,'listSelections'>&Partial<Pick<OwnedRestoreParentCallbacks,'listSelections'>>;
/** Parent bound to the exact inherited ChildProcess, never a socket, browser
 * caller or generic create-backup message. No production attach site. */
export function attachOwnedRestoreParentIpc(child:ChildProcess,options:ParentOptions){
  const ids=identity(options);
  if(!active(child))throw unavailable();
  const usedReviews=new Set<string>();
  let state:State='inert',reviewed:Reviewed|undefined,enabling: {requestId:string;resolve:()=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}|undefined;
  let reviewTimer:ReturnType<typeof setTimeout>|undefined;
  function close(){
    state='closed';reviewed=undefined;
    if(enabling){clearTimeout(enabling.timer);enabling.reject(unavailable());enabling=undefined;}
    clearTimeout(reviewTimer);reviewTimer=undefined;
    child.off('message',onMessage);child.off('disconnect',close);child.off('exit',close);
  }
  async function answerList(value:Record<string,unknown>){
    if(state==='reviewed'&&reviewed&&performance.now()>=reviewed.expires){reviewed=undefined;state='enabled';}
    if(state!=='enabled'||!nonce(value.requestId,ids))throw unavailable();
    const requestId=value.requestId;state='listing';reviewTimer=setTimeout(close,waitMs);
    const raw=await options.listSelections?.().catch(()=>null)??null;
    if(state!=='listing'||!active(child))throw unavailable();
    const selections=raw===null?null:checkedSelections(raw,ids,requestId);
    clearTimeout(reviewTimer);reviewTimer=undefined;state='enabled';
    await sendParent(child,envelope(ids,'list-result',{requestId,selections}));
  }
  async function answerReview(value:Record<string,unknown>){
    if(state==='reviewed'&&reviewed&&performance.now()>=reviewed.expires){reviewed=undefined;state='enabled';}
    if(state!=='enabled')throw unavailable();
    const review=parseReview(value.review,ids);
    if(!nonce(value.requestId,ids,review)||usedReviews.size>=maxReviews*2||usedReviews.has(review.operationId)||usedReviews.has(review.archiveSelectionId))throw unavailable();
    usedReviews.add(review.operationId);usedReviews.add(review.archiveSelectionId);
    const requestId=value.requestId;
    const expires=performance.now()+restoreArchiveAuthenticationTimeoutMs;
    state='reviewing';reviewTimer=setTimeout(close,restoreArchiveAuthenticationTimeoutMs);
    const proof=Object.freeze(Object.create(null)) as OwnedRestoreReviewRequestProof;
    requestProofs.set(proof,{child,ids,review,requestId,expires,live:()=>state==='reviewing'});
    let reservation:BackupRestorationReservation;
    try{reservation=checkedReservation(await options.prepareReview(review,proof),ids,review);}
    catch{
      // A definite rejection of this exact still-live review must not leave
      // the child waiting for its full authentication deadline. Close first:
      // the matched negative reply cannot admit, replay, or re-enable.
      const notify=state==='reviewing'&&active(child)&&performance.now()<expires;
      close();
      if(notify)await sendParent(child,envelope(ids,'review-result',{requestId,reservation:null}));
      return;
    }finally{requestProofs.delete(proof);}
    if(state!=='reviewing'||!active(child)||performance.now()>=expires)throw unavailable();
    clearTimeout(reviewTimer);reviewTimer=undefined;
    reviewed={requestId,review,reservation,expires:performance.now()+reviewTtlMs};state='reviewed';
    await sendParent(child,envelope(ids,'review-result',{requestId,reservation}));
  }
  function acceptReservation(value:Record<string,unknown>){
    if(state!=='reviewed'||!reviewed||value.requestId!==reviewed.requestId)throw unavailable();
    const original=reviewed;reviewed=undefined;state='accepted';
    const reservation=checkedReservation(value.reservation,ids,original.review);
    if(performance.now()>=original.expires||!equal(original.reservation,reservation))throw unavailable();
    const proof=Object.freeze(Object.create(null)) as OwnedRestoreReservationDeliveryProof;
    deliveryProofs.set(proof,{child,ids,review:original.review,requestId:original.requestId,reservation,
      expires:original.expires,live:()=>state==='accepted'});
    options.afterReservation(reservation,original.review,proof);
  }
  function onMessage(value:unknown,socket:unknown){
    if(socket||state==='closed'||!active(child)||!isRestoreMessage(value))return;
    // Once an exact reservation won, replays can never dispatch again.
    if(state==='accepted')return;
    try{
      if(state==='enabling'&&enabling&&message(value,ids,'enabled',['requestId'])&&value.requestId===enabling.requestId){
        const current=enabling;enabling=undefined;clearTimeout(current.timer);state='enabled';current.resolve();return;
      }
      if(message(value,ids,'list-request',['requestId'])){void answerList(value).catch(close);return;}
      if(message(value,ids,'review-request',['requestId','review'])){void answerReview(value).catch(close);return;}
      if(message(value,ids,'reservation',['requestId','reservation'])){acceptReservation(value);return;}
      throw unavailable();
    }catch{close();}
  }
  const isEnabled=()=>state==='enabled'&&active(child);
  async function enable(){
    if(state!=='inert'||!active(child))throw unavailable();
    const requestId=randomUUID();if(!nonce(requestId,ids))throw unavailable();
    state='enabling';
    try{
      const verified=new Promise<void>((resolve,reject)=>{enabling={requestId,resolve,reject,timer:setTimeout(close,waitMs)};});
      await Promise.all([verified,sendParent(child,envelope(ids,'enable',{requestId}))]);
      if(!isEnabled())throw unavailable();
    }catch{close();throw unavailable();}
  }
  child.on('message',onMessage);child.once('disconnect',close);child.once('exit',close);
  return Object.freeze({enable,close,get state(){return state;}});
}
