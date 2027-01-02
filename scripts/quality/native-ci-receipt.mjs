import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {release} from 'node:os';
import {pathToFileURL} from 'node:url';
import {buildEnvironmentEvidence} from './native-ci-environment.mjs';

const repo='miguel-np/personal-budget';
const sha=/^[a-f0-9]{40}$/u,hex=/^[a-f0-9]{64}$/u,digest=/^sha256:[a-f0-9]{64}$/u,decimal=/^[1-9][0-9]{0,20}$/u;
const unavailable=()=>Error('Full native acceptance observation unavailable.');
const check=value=>{if(!value)throw unavailable();};
const safeToken=value=>typeof value==='string'&&/^[a-zA-Z0-9._+-]{1,128}$/u.test(value);
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const validPlatform=value=>['linux/amd64','linux/arm64'].includes(value);
const exactBlobPaths=Object.freeze({
  workflow:'.github/workflows/ci.yml',runner:'scripts/run-approved-actual-ci.sh',
  acceptance:'scripts/actual-owned-restore-acceptance.ts',lock:'package-lock.json',
  policy:'infrastructure/actual/approved-runtime.json',receipt:'scripts/quality/native-ci-receipt.mjs',
});
const observationBlobPaths=Object.freeze({...exactBlobPaths,
  collector:'scripts/quality/native-ci-host-observation.mjs',environment:'scripts/quality/native-ci-environment.mjs',
  dockerObservation:'scripts/quality/native-ci-docker-observation.mjs',fileObservation:'scripts/quality/native-ci-file-observation.mjs',
  packageObservation:'scripts/quality/native-ci-package-fingerprint.mjs',scanRunner:'scripts/scan-approved-actual.sh',
  nativeHelper:'scripts/restore-rename-helper.mjs',nativeSource:'scripts/native/restore-rename-noreplace.c',
  ownerProvenance:'scripts/maintenance-owner-provenance.mjs',ownerKernel:'scripts/maintenance-owner-kernel-lease.mjs',
  runtimePreflight:'scripts/actual-runtime-preflight.ts',fixture:'scripts/hardened-candidate-fixture.ts',nodePin:'.nvmrc',
  applicability:'scripts/quality/native-ci-applicability.mjs',observationRunner:'scripts/run-native-ci-observation.sh',
});
function markers(platform,mode='full'){
  check(validPlatform(platform)&&['full','smoke'].includes(mode));
  if(mode==='smoke')return ['PUBLISHED_HARDENED_APPLICATION_READY','PUBLISHED_HARDENED_ACTIVE_API_BACKUP_REJECTED','PUBLISHED_HARDENED_APPLICATION_STOPPED'];
  return [
    'PB_APPROVED_NATIVE_RESTORE_HELPER_OK '+platform,'ACTUAL_FRESH_BOOTSTRAP_PROOF_OK',
    'ACTUAL_EXISTING_BUDGET_CONNECTION_OK: explicit review, independent download, preserved ledger, no replay, exact local reopen and absent/mismatched cache refusal.',
    'PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: envelope','PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: tracking',
    'PB_APPROVED_OWNED_RUNTIME_LIFECYCLE_OK','PB_APPROVED_WEB_BACKUP_REPEAT_OK','PB_APPROVED_OWNED_RETENTION_OBSERVATION_OK',
    'PB_APPROVED_OWNED_RESTORE_SELECTED_OK','PB_APPROVED_OWNED_RESTORE_STALE_REVIEW_DENIED_OK','PB_APPROVED_OWNED_RESTORE_SELECTION_REQUIRED_OK',
    'PUBLISHED_HARDENED_FRESH_LAUNCHER_OK','PB_APPROVED_WEB_BACKUP_FIRST_KEY_OK','PUBLISHED_HARDENED_ACCEPTANCE_OK'];
}
/** Only fixed standalone lines in order, never a raw trace or arbitrary
 * log text. The caller must already have observed the full shell exit 0. */
export function parseNativeMarkers(log,platform,mode='full'){
  check(typeof log==='string'&&Buffer.byteLength(log)<=16*1024*1024);
  const lines=log.split('\n'),expected=markers(platform,mode);
  let previous=-1;
  for(const marker of expected){
    const first=lines.indexOf(marker);
    check(first>previous&&first===lines.lastIndexOf(marker));previous=first;
  }
  return expected;
}
function exactSource(source,run,paths=exactBlobPaths){
  check(sha.test(source.checkout)&&sha.test(source.tree)&&source.checkout===run.sha&&run.workflowSha===source.checkout);
  check(Array.isArray(source.parents)&&source.parents.length<=2&&source.parents.every(value=>sha.test(value)));
  check(Object.keys(source.blobs).length===Object.keys(paths).length&&Object.keys(paths).every(key=>sha.test(source.blobs[key])));
  return {checkout:source.checkout,tree:source.tree,parents:[...source.parents],
    blobs:Object.fromEntries(Object.keys(paths).map(key=>[key,source.blobs[key]]))};
}
function exactRun(run,platform,event,mode='full'){
  const job=(mode==='full'?'actual-update-acceptance-full':'actual-container-smoke')+(platform==='linux/arm64'?'-arm64':'');
  check(run.repository===repo&&decimal.test(run.repositoryId)&&event.repository?.full_name===repo&&String(event.repository.id)===run.repositoryId);
  check(['pull_request','push','schedule','workflow_dispatch'].includes(run.event)&&decimal.test(run.runId)&&decimal.test(run.runAttempt)&&run.job===job);
  check(run.workflowRef===repo+'/.github/workflows/ci.yml@'+run.ref&&sha.test(run.workflowSha));
  return {repository:repo,repositoryId:run.repositoryId,event:run.event,ref:run.ref,runId:run.runId,runAttempt:run.runAttempt,job,workflowSha:run.workflowSha,workflowRef:run.workflowRef};
}
function exactDispatchRef(ref,eventRef){
  check(typeof ref==='string'&&Buffer.byteLength(ref)<=1024);
  const match=/^refs\/(?:heads|tags)\/(.+)$/u.exec(ref);
  check(match&&!/[\p{Cc}\p{Z}~^:?*\[\\]/u.test(ref)&&!ref.includes('..')&&!ref.includes('@{')&&!ref.endsWith('.'));
  check(ref.split('/').every(part=>part&&!part.startsWith('.')&&!part.endsWith('.lock')));
  check(eventRef===ref||eventRef===match[1]);
}
function exactPr(event,source,run){
  if(run.event!=='pull_request'){
    if(run.event==='workflow_dispatch')exactDispatchRef(run.ref,event.ref);
    else check(run.ref==='refs/heads/main');
    if(run.event==='push')check(event.ref===run.ref&&event.after===source.checkout);
    return null;
  }
  const pr=event.pull_request;
  check(['opened','reopened','synchronize'].includes(event.action)&&Number.isSafeInteger(event.number)&&event.number>0&&pr?.number===event.number);
  check(run.ref==='refs/pull/'+event.number+'/merge'&&pr.base?.ref==='main'&&pr.base.repo?.full_name===repo&&String(pr.base.repo.id)===run.repositoryId);
  check(source.parents.length===2&&pr.base.sha===source.parents[0]&&pr.head?.sha===source.parents[1]);
  return {number:event.number,base:pr.base.sha,head:pr.head.sha,sameRepository:pr.head.repo?.full_name===repo&&String(pr.head.repo.id)===run.repositoryId};
}
function exactEnvironment(environment,platform){
  check(environment.node==='v26.15.1'&&environment.npm==='12.2.3'&&environment.runnerOS==='Linux');
  check(environment.runnerArch===(platform==='linux/arm64'?'ARM64':'X64')&&safeToken(environment.kernel));
  return {node:environment.node,npm:environment.npm,runnerOS:'Linux',runnerArch:environment.runnerArch,kernel:environment.kernel,
    imageOS:safeToken(environment.imageOS)?environment.imageOS:null,imageVersion:safeToken(environment.imageVersion)?environment.imageVersion:null};
}
function exactImage(approved,image,platform){
  const expected=approved.platforms?.[platform],architecture=platform.split('/')[1];
  check(expected&&digest.test(expected.imageId)&&digest.test(expected.manifestDigest)&&sha.test(approved.sourceCommit)&&/^\d+\.\d+\.\d+$/u.test(approved.actualVersion));
  check(approved.reference?.startsWith('ghcr.io/miguel-np/personal-budget-actual@')&&digest.test(approved.reference.split('@')[1]));
  check(image.imageId===expected.imageId&&image.manifestDigest===expected.manifestDigest&&image.sourceCommit===approved.sourceCommit&&image.reference===approved.reference&&image.architecture===architecture);
  return {imageId:image.imageId,manifestDigest:image.manifestDigest,sourceCommit:image.sourceCommit,reference:image.reference,platform,actualVersion:approved.actualVersion};
}
function exactScan(scan,hashes,image){
  check(scan.platform===image.platform&&scan.imageId===image.imageId&&scan.sourceCommit===image.sourceCommit&&scan.reportedVulnerabilities===0);
  check(hex.test(hashes.report)&&hex.test(hashes.db)&&hex.test(hashes.scanIdentity)&&hex.test(hashes.policyIdentity));
  check(scan.reportSha256===hashes.report&&scan.dbMetadataSha256===hashes.db);
  return {reportedVulnerabilities:0,reportSha256:hashes.report,dbMetadataSha256:hashes.db,scanIdentitySha256:hashes.scanIdentity,policyIdentitySha256:hashes.policyIdentity};
}
/** Non-authoritative producer observation. No reuse grant or consumer exists. */
export function buildNativeReceipt(input){
  check(validPlatform(input.platform));
  const source=exactSource(input.source,input.run),run=exactRun(input.run,input.platform,input.event),
    pullRequest=exactPr(input.event,source,run),environment=exactEnvironment(input.environment,input.platform),image=exactImage(input.approved,input.image,input.platform);
  check(typeof input.completedAt==='string'&&new Date(input.completedAt).toISOString()===input.completedAt);
  return Object.freeze({schemaVersion:1,kind:'full-native-acceptance-observation',reuseAuthorized:false,
    source,run,pullRequest,environment,image,scan:exactScan(input.scan,input.hashes,image),
    markers:parseNativeMarkers(input.log,input.platform),completedAt:input.completedAt});
}
export function buildNativeObservation(input){
  const {mode,platform}=input;
  check(['full','smoke'].includes(mode)&&validPlatform(platform));
  const source=exactSource(input.source,input.run,observationBlobPaths),run=exactRun(input.run,platform,input.event,mode),
    pullRequest=exactPr(input.event,source,run),environment=exactEnvironment(input.environment,platform),image=exactImage(input.approved,input.image,platform);
  check(typeof input.completedAt==='string'&&new Date(input.completedAt).toISOString()===input.completedAt);
  const binding={checkout:source.checkout,runId:run.runId,runAttempt:run.runAttempt,job:run.job,platform};
  return Object.freeze({schemaVersion:2,kind:mode==='full'?'full-native-acceptance-observation':'current-native-smoke-observation',
    reuseAuthorized:false,source,run,pullRequest,environment,image,scan:exactScan(input.scan,input.hashes,image),
    markers:parseNativeMarkers(input.log,platform,mode),completedAt:input.completedAt,
    environmentEvidence:buildEnvironmentEvidence(binding,input.before,input.after)});
}
function regularBytes(path,max){
  const info=lstatSync(path);check(info.isFile()&&!info.isSymbolicLink()&&info.size>0&&info.size<=max);
  const data=readFileSync(path);check(data.length===info.size);return data;
}
const json=bytes=>JSON.parse(bytes.toString('utf8'));
function git(args){return execFileSync('/usr/bin/git',args,{encoding:'utf8',timeout:10_000,maxBuffer:128*1024,env:{PATH:'/usr/bin:/bin',LC_ALL:'C',GIT_NO_REPLACE_OBJECTS:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}}).trim();}
function sourceData(paths=exactBlobPaths){
  check(git(['status','--porcelain','--untracked-files=no'])==='');
  const checkout=git(['rev-parse','HEAD']),tree=git(['rev-parse','HEAD^{tree}']);
  // rev-list hides parent edges at shallow checkout boundaries. The verified
  // commit object still contains its actual ordered parents.
  const header=git(['cat-file','commit',checkout]).split('\n\n',1)[0].split('\n');
  check(header[0]==='tree '+tree);
  const parents=header.slice(1).filter(line=>line.startsWith('parent ')).map(line=>line.slice(7));
  check(parents.length<=2&&parents.every((parent,index)=>sha.test(parent)&&header[index+1]==='parent '+parent));
  check(new Set(parents).size===parents.length&&header[parents.length+1]?.startsWith('author '));
  return {checkout,parents,tree,
    blobs:Object.fromEntries(Object.entries(paths).map(([key,path])=>[key,git(['rev-parse','HEAD:'+path])]))};
}
function readScanFiles(root){
  const report=regularBytes(join(root,'actual-hardened-trivy.json'),32*1024*1024),
    db=regularBytes(join(root,'actual-hardened-trivy-db.json'),128*1024),
    scanIdentity=regularBytes(join(root,'actual-hardened-identity.json'),128*1024),
    policyIdentity=regularBytes(join(root,'actual-approved-policy-identity.json'),128*1024);
  return {scan:json(scanIdentity),image:json(policyIdentity),hashes:{report:sha256(report),db:sha256(db),scanIdentity:sha256(scanIdentity),policyIdentity:sha256(policyIdentity)}};
}
function runData(env){
  return {repository:env.GITHUB_REPOSITORY,repositoryId:env.GITHUB_REPOSITORY_ID,event:env.GITHUB_EVENT_NAME,ref:env.GITHUB_REF,
    sha:env.GITHUB_SHA,workflowSha:env.GITHUB_WORKFLOW_SHA,workflowRef:env.GITHUB_WORKFLOW_REF,runId:env.GITHUB_RUN_ID,runAttempt:env.GITHUB_RUN_ATTEMPT,job:env.GITHUB_JOB};
}
function environmentData(env){
  return {node:process.version,npm:execFileSync('npm',['--version'],{encoding:'utf8',timeout:10_000,maxBuffer:4096}).trim(),
    runnerOS:env.RUNNER_OS,runnerArch:env.RUNNER_ARCH,imageOS:env.ImageOS,imageVersion:env.ImageVersion,kernel:release()};
}
function readEnvironmentSnapshot(path){
  try{const bytes=regularBytes(path,8192),data=json(bytes);return bytes.toString('utf8')===JSON.stringify(data)+'\n'?data:{};}
  catch{return null;}
}
function collect(logPath,mode,beforePath,afterPath){
  const env=process.env,root=process.cwd();
  check(env.CI==='true'&&env.GITHUB_ACTIONS==='true'&&env.GITHUB_WORKSPACE===root&&process.platform==='linux');
  const platform=process.arch==='x64'?'linux/amd64':process.arch==='arm64'?'linux/arm64':'unsupported';
  const input={platform,source:sourceData(mode?observationBlobPaths:exactBlobPaths),run:runData(env),environment:environmentData(env),
    event:json(regularBytes(env.GITHUB_EVENT_PATH,2*1024*1024)),log:regularBytes(logPath,16*1024*1024).toString('utf8'),
    approved:json(regularBytes(join(root,exactBlobPaths.policy),128*1024)),...readScanFiles(root),completedAt:new Date().toISOString()};
  return mode?buildNativeObservation({...input,mode,before:readEnvironmentSnapshot(beforePath),after:readEnvironmentSnapshot(afterPath)}):buildNativeReceipt(input);
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{const [, ,logPath,output,mode,before,after,...extra]=process.argv;check(logPath&&output&&extra.length===0&&(!mode||(['full','smoke'].includes(mode)&&before&&after)));writeFileSync(output,JSON.stringify(collect(logPath,mode,before,after))+'\n',{flag:'wx',mode:0o600});}
  catch{process.stderr.write('Native acceptance receipt unavailable; no reuse evidence emitted.\n');process.exitCode=1;}
}
