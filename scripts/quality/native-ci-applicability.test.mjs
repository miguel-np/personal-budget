import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, symlinkSync, renameSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {classifyNativeScope, nativeGatePasses} from './native-ci-applicability.mjs';

const repoName='miguel-np/personal-budget';
const hostedLinux={skip:process.platform!=='linux'};
const git=(root,...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
function fixture(t,{priorPolicy=false}={}){
  const root=mkdtempSync(join(tmpdir(),'pb-native-scope-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  git(root,'init','-q','-b','main');
  git(root,'config','user.name','Synthetic');git(root,'config','user.email','synthetic@example.invalid');
  mkdirSync(join(root,'docs'));mkdirSync(join(root,'scripts'));mkdirSync(join(root,'.github','workflows'),{recursive:true});
  for(const [path,value] of [['docs/glossary.md','original\n'],['docs/features.md','feature\n'],['docs/backup-restore.md','safe\n'],['scripts/runtime.mjs','export {};\n'],['.github/workflows/ci.yml','name: CI\n'],['scripts/quality.tmp','policy\n']])writeFileSync(join(root,path),value);
  if(priorPolicy){mkdirSync(join(root,'scripts','quality'));writeFileSync(join(root,'scripts','quality','native-ci-applicability.mjs'),readFileSync(new URL('./native-ci-applicability.mjs',import.meta.url)));}
  git(root,'add','.');git(root,'commit','-qm','base');const base=git(root,'rev-parse','HEAD');
  const commit=(change)=>{change();git(root,'add','-A');git(root,'commit','-qm','changed');return git(root,'rev-parse','HEAD');};
  function request(change){
    git(root,'checkout','-qb','feature');const head=commit(change);git(root,'checkout','-q','main');
    git(root,'merge','--no-ff','-qm','synthetic merge','feature');const checkout=git(root,'rev-parse','HEAD');
    const payload={action:'synchronize',number:42,repository:{full_name:repoName},pull_request:{number:42,base:{ref:'main',sha:base,repo:{full_name:repoName}},head:{ref:'feature',sha:head,repo:{full_name:repoName}}}};
    return {root,event:'pull_request',repository:repoName,ref:'refs/pull/42/merge',checkout,payload};
  }
  function push(change){const checkout=commit(change);return {root,event:'push',repository:repoName,ref:'refs/heads/main',checkout,payload:{repository:{full_name:repoName},ref:'refs/heads/main',before:base,after:checkout,created:false,deleted:false,forced:false}};}
  return {root,request,push};
}
const modify=(root,path,value='edited\n')=>()=>writeFileSync(join(root,path),value);

test('positive existing ordinary approved documentation on exact synthetic merge',hostedLinux,t=>{
  const f=fixture(t),input=f.request(modify(f.root,'docs/glossary.md'));
  assert.equal(classifyNativeScope(input),'docs-only');
  for(const altered of [
    {...input,checkout:input.payload.pull_request.head.sha},
    {...input,ref:'refs/pull/43/merge'},
    {...input,repository:'other/repo'},
    {...input,payload:{...input.payload,pull_request:{...input.payload.pull_request,head:{...input.payload.pull_request.head,repo:{full_name:'other/repo'}}}}},
    {...input,payload:{...input.payload,pull_request:{...input.payload.pull_request,base:{...input.payload.pull_request.base,sha:input.payload.pull_request.head.sha}}}},
    {...input,event:'schedule'}, {...input,event:'workflow_dispatch'}, {...input,event:'merge_group'},
  ])assert.equal(classifyNativeScope(altered),'full');
});

test('positive exact one-parent main push, force/delete/missing prior are full',hostedLinux,t=>{
  const f=fixture(t),input=f.push(modify(f.root,'docs/features.md'));
  assert.equal(classifyNativeScope(input),'docs-only');
  for(const changed of [{forced:true},{created:true},{deleted:true},{before:'0'.repeat(40)},{after:'a'.repeat(40)},{ref:'refs/heads/other'}])
    assert.equal(classifyNativeScope({...input,payload:{...input.payload,...changed}}),'full');
});

for(const [name,change] of [
  ['runtime',f=>modify(f.root,'scripts/runtime.mjs')()],
  ['operational docs',f=>modify(f.root,'docs/backup-restore.md')()],
  ['new docs path',f=>modify(f.root,'docs/new.md')()],
  ['deleted allowed',f=>rmSync(join(f.root,'docs/glossary.md'))],
  ['rename approved paths',f=>{rmSync(join(f.root,'docs/features.md'));renameSync(join(f.root,'docs/glossary.md'),join(f.root,'docs/features.md'));}],
  ['mode change',f=>chmodSync(join(f.root,'docs/glossary.md'),0o755)],
  ['symlink',f=>{rmSync(join(f.root,'docs/glossary.md'));symlinkSync('features.md',join(f.root,'docs/glossary.md'));}],
  ['binary',f=>writeFileSync(join(f.root,'docs/glossary.md'),Buffer.from([0xff,0x00]))],
  ['oversized',f=>modify(f.root,'docs/glossary.md','x'.repeat(300_000))()],
  ['workflow and docs',f=>{modify(f.root,'docs/glossary.md')();modify(f.root,'.github/workflows/ci.yml')();}],
])test('full native acceptance required on '+name,hostedLinux,t=>{const f=fixture(t);assert.equal(classifyNativeScope(f.request(()=>change(f))),'full');});

test('required gates accept only exact full success or positive docs-only omission',()=>{
  assert.equal(nativeGatePasses('full','success','success','success'),true);
  assert.equal(nativeGatePasses('docs-only','success','success','skipped'),true);
  for(const mode of ['full','docs-only','reuse','','unknown'])for(const scope of ['success','failure','cancelled','skipped',''])for(const smoke of ['success','failure','cancelled','skipped',''])for(const full of ['success','failure','cancelled','skipped','']){
    const expected=scope==='success'&&smoke==='success'&&((mode==='full'&&full==='success')||(mode==='docs-only'&&full==='skipped'));
    assert.equal(nativeGatePasses(mode,scope,smoke,full),expected);
  }
});

function runActualScopeStep(t,input){
  const privateDir=mkdtempSync(join(tmpdir(),'pb-native-event-'));t.after(()=>rmSync(privateDir,{recursive:true,force:true}));
  const eventPath=join(privateDir,'event.json'),output=join(privateDir,'output');
  writeFileSync(eventPath,JSON.stringify(input.payload));writeFileSync(output,'');
  const workflow=readFileSync(new URL('../../.github/workflows/ci.yml',import.meta.url),'utf8');
  const match=/id: scope\n[\s\S]*?run: \|\n((?: {10}[^\n]*\n)+)/u.exec(workflow);
  assert(match,'The actual CI scope step must be present.');
  const script=match[1].split('\n').map(line=>line.slice(10)).join('\n');
  execFileSync('bash',['-c',script],{cwd:input.root,env:{PATH:process.env.PATH,GITHUB_EVENT_NAME:input.event,
    GITHUB_EVENT_PATH:eventPath,GITHUB_REPOSITORY:input.repository,GITHUB_REF:input.ref,GITHUB_SHA:input.checkout,
    PR_BASE:input.payload.pull_request?.base.sha??'',PUSH_BEFORE:input.payload.before??'',RUNNER_TEMP:privateDir,GITHUB_OUTPUT:output}});
  return readFileSync(output,'utf8');
}
test('actual CI scope step first landing is full when no protected base policy exists',hostedLinux,t=>{
  const f=fixture(t),input=f.request(modify(f.root,'docs/glossary.md'));
  assert.equal(runActualScopeStep(t,input),'mode=full\n');
});
test('actual CI scope step uses prior protected policy for documentation-only',hostedLinux,t=>{
  const f=fixture(t,{priorPolicy:true}),input=f.request(modify(f.root,'docs/glossary.md'));
  assert.equal(runActualScopeStep(t,input),'mode=docs-only\n');
});
test('actual CI scope step cannot trust a changed current policy to self-exempt',hostedLinux,t=>{
  const f=fixture(t,{priorPolicy:true}),input=f.request(()=>{
    modify(f.root,'docs/glossary.md')();modify(f.root,'scripts/quality/native-ci-applicability.mjs','console.log("docs-only");\n')();
  });
  assert.equal(runActualScopeStep(t,input),'mode=full\n');
});

test('unsupported non-Linux classifier never exempts a change',{skip:process.platform==='linux'},t=>{const f=fixture(t),input=f.request(modify(f.root,'docs/glossary.md'));assert.equal(classifyNativeScope(input),'full');});
