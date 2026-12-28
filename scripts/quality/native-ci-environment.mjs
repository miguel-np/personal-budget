import {createHash} from 'node:crypto';

export const environmentFields=Object.freeze(['runner','os','filesystem','node','npm','compiler','ownerPackages','docker']);
export const scannerReference='aquasec/trivy:0.69.3@sha256:bcc376de8d77cfe086a917230e818dc9f8528e3c852f7b1aff648949b6258d1c';
const hash=/^[a-f0-9]{64}$/u,sha=/^[a-f0-9]{40}$/u,decimal=/^[1-9][0-9]{0,20}$/u;
const reasons=new Set(['host','filesystem','toolchain','package','docker','scanner']);
const jobs=new Set(['actual-update-acceptance-full','actual-update-acceptance-full-arm64','actual-container-smoke','actual-container-smoke-arm64']);
const record=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(key=>Object.hasOwn(x,key));
const validBinding=x=>record(x,['checkout','runId','runAttempt','job','platform'])&&Object.values(x).every(value=>typeof value==='string')&&sha.test(x.checkout)&&decimal.test(x.runId)&&decimal.test(x.runAttempt)&&jobs.has(x.job)&&
  x.platform===(x.job.endsWith('-arm64')?'linux/arm64':'linux/amd64');
const sameBinding=(a,b)=>Object.keys(a).every(key=>a[key]===b[key]);
const validFields=x=>record(x,environmentFields)&&environmentFields.every(key=>typeof x[key]==='string'&&hash.test(x[key]));
const validScanner=(x,b)=>record(x,['reference','imageId','architecture'])&&x.reference===scannerReference&&typeof x.imageId==='string'&&typeof x.architecture==='string'&&/^sha256:[a-f0-9]{64}$/u.test(x.imageId)&&'linux/'+x.architecture===b.platform;
const unavailable=reason=>({kind:'unavailable',reason});
export const digestValue=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function bindEnvironmentSnapshot(binding,phase,fields,scanner,reason){
  return reason===undefined?{binding,phase,fields,scanner}:{binding,phase,fields,scanner,reason};
}
export function environmentBinding(env,arch){
  const platform=arch==='x64'?'linux/amd64':arch==='arm64'?'linux/arm64':'unsupported';
  return {checkout:env.GITHUB_SHA,runId:env.GITHUB_RUN_ID,runAttempt:env.GITHUB_RUN_ATTEMPT,job:env.GITHUB_JOB,platform};
}
function classifySnapshot(snapshot,binding,phase){
  if(snapshot===null)return 'missing-observation';
  const unavailableShape=record(snapshot,['binding','phase','fields','scanner','reason']);
  if(!unavailableShape&&!record(snapshot,['binding','phase','fields','scanner']))return 'invalid-observation';
  if(!validBinding(snapshot.binding)||!sameBinding(binding,snapshot.binding)||snapshot.phase!==phase)return 'invalid-observation';
  if(unavailableShape)return snapshot.fields===null&&snapshot.scanner===null&&reasons.has(snapshot.reason)?snapshot.reason:'invalid-observation';
  if(!validFields(snapshot.fields)||(phase==='before'?snapshot.scanner!==null:!validScanner(snapshot.scanner,binding)))return 'invalid-observation';
  return null;
}
export function buildEnvironmentEvidence(binding,before,after){
  if(!validBinding(binding))return unavailable('invalid-observation');
  const first=classifySnapshot(before,binding,'before'),last=classifySnapshot(after,binding,'after');
  if(first==='invalid-observation'||last==='invalid-observation')return unavailable('invalid-observation');
  if(first||last)return unavailable(first??last);
  if(environmentFields.some(key=>before.fields[key]!==after.fields[key]))return unavailable('drift');
  const fields=Object.fromEntries(environmentFields.map(key=>[key,before.fields[key]]));
  const scanner={reference:after.scanner.reference,imageId:after.scanner.imageId,architecture:after.scanner.architecture};
  return {kind:'observed',fingerprintSha256:digestValue({fields,scanner}),fields,scanner};
}
