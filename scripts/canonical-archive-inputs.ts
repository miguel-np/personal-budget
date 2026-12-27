import { createHash } from 'node:crypto';
import { realpath, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { assertApprovedRuntimeOwnerLease } from './actual-runtime-lock.mjs';
import { verifyCompletedSnapshot, verifyRetiredHistory, type CompletedSnapshot } from './maintenance-journal-history.js';
import { RetainedReviewScratchError, assertCompletedWorkspacesClear } from './canonical-archive-workspace.js';
import { openFixedArchivePair,digestSource,exactSidecar,sameReadback,type Readback } from './canonical-archive-source.js';
import { assertApprovedInventoryMember } from './approved-restore-pair-readback.js';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { resolveApprovedRuntimeForHost } from './actual-runtime-preflight.js';
import { closeRotationHandles,fdPath, listBoundedNames, openMaintenanceParents, openPrivateFile, privateDirectory, readPrivateBytes,verifyPrivateFile,verifyRotationScope,type PrivateFile, type PrivateDirectory } from './maintenance-rotation-files.js';

const marker = '.full-restore-preflight-fixture';
const contextName = '.full-restore-preflight-context.json';
const maxCipherBytes = 64n * 1024n * 1024n;
const contextSchema = z.object({ bootId: z.string().uuid(), contextHash: z.string().regex(/^[a-f0-9]{64}$/u) }).strict();
const unavailable = () => new Error('Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.');

async function assertSyntheticRoot(root: string, handles: FileHandle[]): Promise<PrivateDirectory> {
  if (process.platform !== 'linux' || dirname(root) !== await realpath(tmpdir()) ||
      !/^pb-full-restore-preflight-[A-Za-z0-9]{6}$/u.test(basename(root))) throw unavailable();
  return privateDirectory(root, root, handles);
}

export type ReviewAuthority = { readonly kind: 'synthetic'; readonly archiveName: string } |
  { readonly kind: 'completed'; readonly snapshot: CompletedSnapshot } |
  { readonly kind: 'retired'; readonly snapshot: CompletedSnapshot; readonly retiredProof: unknown } |
  { readonly kind: 'selected-readback'; readonly archiveName: string; readonly ownerBootId: string };
interface ReviewContext {
  readonly directories: readonly PrivateDirectory[];
  readonly files: readonly PrivateFile[];
  readonly context: Readback['context'];
}
async function syntheticContext(hardened: PrivateDirectory, fixtureRoot: PrivateDirectory, handles: FileHandle[]): Promise<ReviewContext> {
  const fixture = await openPrivateFile(join(fdPath(hardened.handle), marker), 128n, handles);
  if ((await readPrivateBytes(fixture)).toString('utf8') !== 'personal-budget-synthetic-full-restore-preflight-v1\n') throw unavailable();
  const contextFile = await openPrivateFile(join(fdPath(hardened.handle), contextName), 512n, handles);
  const context = contextSchema.parse(JSON.parse((await readPrivateBytes(contextFile)).toString('utf8')) as unknown);
  return { directories: [fixtureRoot], files: [fixture, contextFile], context };
}

export async function verifyReadbackAuthority(root: string, lease: unknown, authority: ReviewAuthority): Promise<void> {
  if (authority.kind === 'completed') await verifyCompletedSnapshot(root, lease, authority.snapshot);
  else if (authority.kind === 'retired') await verifyRetiredHistory(root, lease, authority.retiredProof, authority.snapshot);
  else if (authority.kind === 'selected-readback') await assertApprovedRuntimeOwnerLease(root, lease, authority.ownerBootId);
}

async function verifyAuthority(root: string, lease: unknown, authority: ReviewAuthority) {
  const completed = authority.kind === 'completed' || authority.kind === 'retired' ? authority.snapshot : null;
  const bounded = authority.kind !== 'synthetic';
  await verifyReadbackAuthority(root, lease, authority);
  const expected = completed?.record.archive;
  const archiveName = authority.kind === 'synthetic' || authority.kind === 'selected-readback' ? authority.archiveName : expected?.name ?? '';
  if (completed && (!expected?.digest || !expected.manifestHash)) throw unavailable();
  if (!isCanonicalBackupArchiveName(archiveName)) throw unavailable();
  return { completed, expected, archiveName, bounded };
}

export async function openReviewInputs(root: string, lease: unknown, authority: ReviewAuthority, handles: FileHandle[]) {
  const { completed, expected, archiveName, bounded } = await verifyAuthority(root, lease, authority);
  const fixtureRoot = authority.kind === 'synthetic' ? await assertSyntheticRoot(root, handles) : null;
  const parents = await openMaintenanceParents(root, lease, handles);
  const review = fixtureRoot ? await syntheticContext(parents.hardened, fixtureRoot, handles)
    : { directories: [], files: [], context: null };
  // A prior interrupted or uncertain scratch is not ours to retire or reuse.
  if (!bounded && (await listBoundedNames(parents.hardened, 256)).some(name => name.startsWith('.full-restore-review-'))) throw new RetainedReviewScratchError();
  const runtime = await resolveApprovedRuntimeForHost(root);
  if (completed && (completed.record.imageId !== runtime.identity.imageId || completed.record.platform !== runtime.identity.platform)) throw unavailable();
  const backups = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), join(parents.hardened.canonical, 'backups'), handles);
  if (bounded) await assertCompletedWorkspacesClear(parents, backups);
  const {archive,sidecar,key}=await openFixedArchivePair(parents,backups,archiveName,bounded?BigInt(Number.MAX_SAFE_INTEGER):maxCipherBytes,handles);
  if (authority.kind === 'selected-readback') await assertApprovedInventoryMember(root, lease, authority.ownerBootId, archiveName, archive, runtime);
  return { completed, expected, archiveName, bounded, parents, review, runtime, backups, archive, sidecar, key };
}

interface SyntheticPairBinding{readonly archiveName:string;readonly readback:Readback;readonly expires:number}
/** Fixture-only descriptor readback after the caller has resolved its opaque
 * synthetic proofs. openReviewInputs independently checks the fixture root
 * and marker, never actual owner authority. */
export async function verifySyntheticArchivePairSources(root:string,lease:unknown,bindings:readonly SyntheticPairBinding[]):Promise<void>{
  const handles:FileHandle[]=[];
  try{
    if(bindings.length!==2||bindings[0]!.archiveName===bindings[1]!.archiveName||bindings.some(binding=>performance.now()>=binding.expires))throw unavailable();
    const pairs=[];
    for(const binding of bindings){
      const inputs=await openReviewInputs(root,lease,{kind:'synthetic',archiveName:binding.archiveName},handles);
      const {archive,sidecar,key,archiveName,parents,review,backups,runtime}=inputs;
      const sources=[...review.files,archive,sidecar,key],directories=[...review.directories,backups];
      const digest=await digestSource(archive);
      exactSidecar(await readPrivateBytes(sidecar),archiveName,digest);
      const keyBytes=await readPrivateBytes(key);
      let keyHash:string;try{keyHash=createHash('sha256').update(keyBytes).digest('hex');}finally{keyBytes.fill(0);}
      const observed:Readback={directories:[parents.local.info,parents.hardened.info,...directories.map(item=>item.info)],
        files:sources.map(source=>source.info),digest,manifestHash:binding.readback.manifestHash,keyHash,runtime,context:review.context};
      if(!sameReadback(binding.readback,observed))throw unavailable();
      pairs.push({binding,parents,directories,sources,runtime});
    }
    const finalRuntime=await resolveApprovedRuntimeForHost(root);
    for(const {binding,parents,directories,runtime} of pairs){
      if(JSON.stringify(finalRuntime)!==JSON.stringify(runtime)||performance.now()>=binding.expires)throw unavailable();
      await verifyRotationScope(root,lease,parents,directories);
    }
    // Read every held descriptor and its exact original path again only after
    // both source hashes and all configuration/context reads have settled.
    await Promise.all(pairs.flatMap(pair=>pair.sources.map(verifyPrivateFile)));
    if(pairs.some(pair=>performance.now()>=pair.binding.expires))throw unavailable();
  }finally{await closeRotationHandles(handles);}
}
