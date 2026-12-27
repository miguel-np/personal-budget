import { z } from 'zod';

const unavailable=()=>Error('Exact restored SDK cache policy was not established. Preserve all roots and do not start the SDK.');
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const positive=z.string().regex(/^[1-9][0-9]{0,30}$/u);
const identity=z.object({
  dev:z.string().regex(/^(?:0|[1-9][0-9]{0,30})$/u),ino:positive,uid:positive,gid:positive,mode:z.literal(String(0o40700)),
}).strict();
const provenance=z.object({
  operationId:z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
  installedRecordHash:hash,retiredHistoryHash:hash,
  imageId:z.string().regex(/^sha256:[a-f0-9]{64}$/u),platform:z.enum(['linux/amd64','linux/arm64']),
  legacy:identity,appState:identity,cache:identity,
}).strict();
const marker=provenance.extend({
  version:z.literal(1),kind:z.literal('approved-restored-sdk-cache'),
  cacheName:z.literal('sdk-cache-v1'),selection:z.literal('explicit-only'),
}).strict();
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

function plainRecord(input:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!input||typeof input!=='object'||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==keys.length)throw unavailable();
  const fields=Object.getOwnPropertyDescriptors(input);
  if(!keys.every(key=>Object.hasOwn(fields[key]??{},'value')))throw unavailable();
  return Object.fromEntries(keys.map(key=>[key,fields[key]!.value]));
}
function readIdentity(input:unknown){
  const result=identity.safeParse(plainRecord(input,Object.keys(identity.shape)));
  if(!result.success)throw unavailable();
  return result.data;
}
function readProvenance(input:unknown,isMarker:boolean){
  const fields=plainRecord(input,Object.keys(isMarker?marker.shape:provenance.shape));
  for(const name of ['legacy','appState','cache'])fields[name]=readIdentity(fields[name]);
  if(isMarker&&!marker.safeParse(fields).success)throw unavailable();
  const result=provenance.safeParse(Object.fromEntries(Object.keys(provenance.shape).map(name=>[name,fields[name]])));
  if(!result.success)throw unavailable();
  const value=result.data;
  const roots=[value.legacy,value.appState,value.cache];
  if(new Set(roots.map(root=>root.dev+':'+root.ino)).size!==roots.length||
    roots.some(root=>root.dev!==value.legacy.dev||root.uid!==value.legacy.uid||root.gid!==value.legacy.gid)||
    value.installedRecordHash===value.retiredHistoryHash)throw unavailable();
  return value;
}
export type RestoreCachePolicy={readonly kind:'ordinary-existing'}|
  {readonly kind:'restored-split';readonly cacheName:'sdk-cache-v1';readonly selection:'explicit-only'};

/** Dormant, structural policy only. The future caller must obtain positive
 * absence/existence via fixed canonical descriptor-anchored paths, actual
 * retired history verification and exact current approved owner/runtime.
 * Matching objects do not authorize startup, mkdir, marker issuance, cache
 * replacement, history retirement or SDK selection. No attach site exists. */
export function matchRestoreCachePolicy(input:unknown):RestoreCachePolicy{
  const data=plainRecord(input,['marker','history','legacy','appState','cache']);
  const legacy=readIdentity(data.legacy),app=readIdentity(data.appState);
  if(legacy.dev===app.dev&&legacy.ino===app.ino)throw unavailable();
  if(data.marker===null&&data.history===null&&data.cache===null)return Object.freeze({kind:'ordinary-existing'});
  // Any missing/unknown association, including a child with no marker or a
  // retired restore with a missing child, is never ordinary legacy fallback.
  const stored=readProvenance(data.marker,true),verified=readProvenance(data.history,false);
  const cache=readIdentity(data.cache);
  if(!equal(stored,verified)||!equal(stored.legacy,legacy)||!equal(stored.appState,app)||!equal(stored.cache,cache))throw unavailable();
  return Object.freeze({kind:'restored-split',cacheName:'sdk-cache-v1',selection:'explicit-only'});
}
