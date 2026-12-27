import { z } from 'zod';

const unavailable=()=>Error('Exact full-restore readiness was not established. Keep both gates fenced and preserve all copies.');
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const uuid=z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
const identity=z.object({dev:z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u),ino:z.string().regex(/^[1-9][0-9]{0,30}$/u)}).strict();
const expectation=z.object({
  ownerBootId:uuid,operationId:uuid,previousApiBootId:uuid,freshApiBootId:uuid,
  previousContextKey:hash,previousMovementContext:hash,installedRecordHash:hash,
  imageId:z.string().regex(/^sha256:[a-f0-9]{64}$/u),platform:z.enum(['linux/amd64','linux/arm64']),
  containerId:hash,installedActualIdentity:identity,
}).strict();
const observation=expectation.extend({
  kind:z.literal('restore-full'),actualHealth:z.literal('healthy'),bindTarget:z.literal('/data'),
  boundActualIdentity:identity,frontendGate:z.literal('fenced'),apiGate:z.literal('fenced'),
  creationPending:z.literal(false),inventoryBefore:z.unknown(),inventoryAfter:z.unknown(),
  contextKey:hash.nullable(),movementContext:hash.nullable(),
  readyStatus:z.enum(['configured','budget_selection_required']),
}).strict();

type Expected=z.infer<typeof expectation>;
export type RestoreSelection={readonly kind:'require-previous';readonly key:string}|{readonly kind:'selection-required'};
export type RestoreReadiness={readonly status:'configured';readonly contextKey:string;readonly movementContext:string}|
  {readonly status:'budget_selection_required';readonly contextKey:null;readonly movementContext:null};

// Only own exact plain data is eligible for structural matching. This is not
// a permit, a verifier of source provenance, or a startup admission bypass.
function plainRecord(input:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!input||typeof input!=='object'||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==keys.length)throw unavailable();
  const fields=Object.getOwnPropertyDescriptors(input);
  if(!keys.every(key=>Object.hasOwn(fields[key]??{},'value')))throw unavailable();
  return Object.fromEntries(keys.map(key=>[key,fields[key]!.value]));
}
function parseExpected(input:unknown):Expected{
  const data=plainRecord(input,Object.keys(expectation.shape));
  data.installedActualIdentity=plainRecord(data.installedActualIdentity,Object.keys(identity.shape));
  const result=expectation.safeParse(data);
  if(!result.success)throw unavailable();
  const value=result.data;
  if(new Set([value.ownerBootId,value.operationId,value.previousApiBootId,value.freshApiBootId]).size!==4||
    value.previousContextKey===value.previousMovementContext)throw unavailable();
  return value;
}
function inventory(input:unknown):readonly string[]{
  // Actual's authenticated list is bounded to 1000 entries. At the limit
  // completeness cannot be established; a missing prior key is not proof.
  if(!Array.isArray(input)||Object.getPrototypeOf(input)!==Array.prototype||input.length>=1000||
    Reflect.ownKeys(input).length!==input.length+1)throw unavailable();
  const values:string[]=[];
  for(let index=0;index<input.length;index++){
    const field=Object.getOwnPropertyDescriptor(input,String(index));
    if(!field||!Object.hasOwn(field,'value')||!hash.safeParse(field.value).success)throw unavailable();
    values.push(field.value as string);
  }
  if(new Set(values).size!==values.length)throw unavailable();
  return values.sort();
}
/** The inventory must previously have been positively enumerated through the
 * fresh authenticated local SDK without its ordinary auto-selection path. */
export function restoreSelectionFromVerifiedInventory(previous:unknown,entries:unknown):RestoreSelection{
  const key=hash.safeParse(previous);
  if(!key.success)throw unavailable();
  return inventory(entries).includes(key.data)?Object.freeze({kind:'require-previous',key:key.data}):Object.freeze({kind:'selection-required'});
}

/** Pure, deliberately unconnected matching contract. A future caller must
 * obtain the expectation from a genuine installed-disk/journal capability
 * and observations from the exact approved container and fresh owned child.
 * Passing matching objects can never authorize restart, admit, retirement,
 * or claim installed data. No production issuer or attach site exists. */
export function matchRestoreReadiness(expectedInput:unknown,observedInput:unknown):RestoreReadiness{
  const expected=parseExpected(expectedInput),data=plainRecord(observedInput,Object.keys(observation.shape));
  const observedExpected=parseExpected(Object.fromEntries(Object.keys(expectation.shape).map(key=>[key,data[key]])));
  if(JSON.stringify(observedExpected)!==JSON.stringify(expected))throw unavailable();
  data.installedActualIdentity=observedExpected.installedActualIdentity;
  data.boundActualIdentity=plainRecord(data.boundActualIdentity,Object.keys(identity.shape));
  const result=observation.safeParse(data);
  if(!result.success)throw unavailable();
  const value=result.data;
  if(JSON.stringify(value.boundActualIdentity)!==JSON.stringify(expected.installedActualIdentity))throw unavailable();
  const before=inventory(value.inventoryBefore),after=inventory(value.inventoryAfter);
  if(JSON.stringify(before)!==JSON.stringify(after))throw unavailable();
  const selection=restoreSelectionFromVerifiedInventory(expected.previousContextKey,before);
  if(selection.kind==='selection-required'){
    if(value.readyStatus!=='budget_selection_required'||value.contextKey!==null||value.movementContext!==null)throw unavailable();
    return Object.freeze({status:'budget_selection_required',contextKey:null,movementContext:null});
  }
  if(value.readyStatus!=='configured'||value.contextKey!==selection.key||value.movementContext===null||
    value.movementContext===selection.key||value.movementContext===expected.previousMovementContext)throw unavailable();
  return Object.freeze({status:'configured',contextKey:selection.key,movementContext:value.movementContext});
}
