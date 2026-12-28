import {execFileSync} from 'node:child_process';
import {readFileSync, realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const repositoryName='miguel-np/personal-budget';
const sha=/^[a-f0-9]{40}$/u;
const objectHash=value=>typeof value==='string'&&sha.test(value)&&!/^0+$/u.test(value);
const approvedDocs=new Set(['CHANGELOG.md','docs/glossary.md','docs/product-experience.md','docs/design-system.md','docs/features.md','docs/roadmap.md']);
const maxDocumentBytes=256*1024;
const invalid=()=>new Error('Native scope is unconfirmed.');
function git(root,args,maxBuffer=128*1024){
  return execFileSync('/usr/bin/git',['-C',root,...args],{env:{PATH:'/usr/bin:/bin',LC_ALL:'C',GIT_NO_REPLACE_OBJECTS:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},maxBuffer,timeout:10_000,stdio:['ignore','pipe','ignore']});
}
const ascii=value=>value.toString('utf8').trim();
function matchingRepo(value){return value?.full_name===repositoryName;}
function validPrHead(head){return matchingRepo(head?.repo)&&typeof head.ref==='string'&&Boolean(head.ref)&&head.ref!=='main'&&objectHash(head.sha);}
function prBase(input,parents){
  const payload=input.payload,pr=payload.pull_request;
  if(!['opened','reopened','synchronize'].includes(payload.action)||!Number.isSafeInteger(payload.number)||payload.number<=0||
    pr?.number!==payload.number||input.ref!=='refs/pull/'+payload.number+'/merge'||pr.base?.ref!=='main'||
    !matchingRepo(pr.base.repo)||!validPrHead(pr.head)||!objectHash(pr.base.sha)||pr.base.sha===pr.head.sha||parents.length!==2||
    parents[0]!==pr.base.sha||parents[1]!==pr.head.sha)throw invalid();
  return parents[0];
}
function pushBase(input,parents){
  const p=input.payload;
  if(input.ref!=='refs/heads/main'||p.ref!==input.ref||p.created!==false||p.deleted!==false||p.forced!==false||
    p.after!==input.checkout||!objectHash(p.before)||parents.length!==1||parents[0]!==p.before)throw invalid();
  return p.before;
}
function exactBase(input){
  if(input.repository!==repositoryName||!matchingRepo(input.payload?.repository)||!objectHash(input.checkout)||
    typeof input.root!=='string'||realpathSync(input.root)!==input.root||
    ascii(git(input.root,['rev-parse','--show-toplevel']))!==input.root||
    ascii(git(input.root,['rev-parse','HEAD']))!==input.checkout||
    ascii(git(input.root,['rev-parse','--is-shallow-repository']))!=='false')throw invalid();
  const [commit,...parents]=ascii(git(input.root,['rev-list','--parents','-n','1',input.checkout])).split(' ');
  if(commit!==input.checkout||parents.some(value=>!objectHash(value)))throw invalid();
  if(input.event==='pull_request')return prBase(input,parents);
  if(input.event==='push')return pushBase(input,parents);
  throw invalid();
}
function textBlob(root,oid){
  if(ascii(git(root,['cat-file','-t',oid]))!=='blob')return false;
  const bytes=git(root,['cat-file','blob',oid],maxDocumentBytes+1);
  if(bytes.length===0||bytes.length>maxDocumentBytes||bytes.includes(0))return false;
  try{new TextDecoder('utf-8',{fatal:true}).decode(bytes);return true;}catch{return false;}
}
function approvedChanges(root,base,checkout){
  const raw=git(root,['diff','--raw','--no-abbrev','--no-renames','--no-ext-diff','--no-textconv','--ignore-submodules=none','-z',base,checkout,'--']);
  if(raw.length===0||raw.at(-1)!==0)return false;
  const fields=new TextDecoder('utf-8',{fatal:true}).decode(raw).split('\0');fields.pop();
  if(fields.length%2!==0||fields.length>approvedDocs.size*2)return false;
  const seen=new Set();
  for(let i=0;i<fields.length;i+=2){
    const match=/^:100644 100644 ([a-f0-9]{40}) ([a-f0-9]{40}) M$/u.exec(fields[i]),path=fields[i+1];
    if(!match||!approvedDocs.has(path)||seen.has(path)||!objectHash(match[1])||!objectHash(match[2])||match[1]===match[2])return false;
    seen.add(path);
    if(!textBlob(root,match[1])||!textBlob(root,match[2]))return false;
  }
  return seen.size>0;
}
/** Positive documentation-only classification. Any unsupported event, graph,
 * path, blob, malformed output or filesystem error requires full native CI. */
export function classifyNativeScope(input){
  try{
    if(process.platform!=='linux'||!['pull_request','push'].includes(input.event))return 'full';
    const base=exactBase(input);
    return approvedChanges(input.root,base,input.checkout)?'docs-only':'full';
  }catch{return 'full';}
}
export function nativeGatePasses(mode,scope,smoke,full){
  return scope==='success'&&smoke==='success'&&((mode==='full'&&full==='success')||(mode==='docs-only'&&full==='skipped'));
}
function main(args){
  if(args[0]==='classify'&&args.length===6){
    const [,root,event,repository,ref,checkout]=args;
    let payload;
    try{const path=process.env.PB_NATIVE_EVENT_PATH;if(statSync(path).size<=2*1024*1024)payload=JSON.parse(readFileSync(path,'utf8'));}catch{}
    process.stdout.write(classifyNativeScope({root,event,repository,ref,checkout,payload})+'\n');
  }else if(args[0]==='gate'&&args.length===5&&nativeGatePasses(...args.slice(1))){
    process.stdout.write(args[1]==='full'?'Full native acceptance verified.\n':'Full native acceptance not applicable to approved documentation-only change; fresh native smoke and scan passed.\n');
  }else process.exitCode=1;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)main(process.argv.slice(2));
