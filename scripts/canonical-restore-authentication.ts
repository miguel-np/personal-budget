import {observeRestoreProofStep as trace} from './restore-proof-diagnostics.mjs';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,statfs,writeFile,type FileHandle} from 'node:fs/promises';
import {basename,join} from 'node:path';
import type {FullRestorePreview} from './full-restore-preflight.js';
import type {SyntheticRestoreInstallationWitness} from './synthetic-restore-installation.js';
import {RetainedReviewScratchError,assertCompletedWorkspacesClear,verifyExtracted} from './canonical-archive-workspace.js';
import {copyCiphertext,recheckSourceBytes,exactSidecar,type Readback} from './canonical-archive-source.js';
import {openReviewInputs,verifyReadbackAuthority,type ReviewAuthority} from './canonical-archive-inputs.js';
import {verifyRehearsal,verifyCanonicalStage,type CanonicalStageRequest} from './canonical-private-rehearsal.js';
import {resolveApprovedRuntimeForHost} from './actual-runtime-preflight.js';
import {closeRotationHandles,fdPath,privateDirectory,readPrivateBytes,verifyDirectory,verifyPrivateFile,verifyRotationScope,type PrivateDirectory} from './maintenance-rotation-files.js';
const unavailable=()=>Error('Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.');
export interface Verified {readonly readback:Readback;readonly preview:FullRestorePreview;readonly installationWitness?:SyntheticRestoreInstallationWitness}
export async function authenticate(root: string, lease: unknown, authority: ReviewAuthority, rehearsal?: {readonly readback:Readback;readonly expires:number}, stage?: CanonicalStageRequest): Promise<Verified> {
  const handles: FileHandle[] = [];
  let scratch: PrivateDirectory | undefined;
  let createdScratch = false;
  let keyBytes: Buffer | undefined;
  try {
    const {completed, expected, archiveName, bounded, parents, review, runtime, backups, archive, sidecar, key} =
      await trace('archive-inputs',()=>openReviewInputs(root, lease, authority, handles));
    keyBytes = await readPrivateBytes(key);
    const sources = [...review.files, archive, sidecar, key];
    const directories = [...review.directories, backups];
    await trace('archive-initial-scope',()=>verifyRotationScope(root, lease, parents, directories));
    // Conservative scratch allocation bound: ciphertext, authenticated compressed
    // plaintext, expanded tree and headroom. Never reserve or write to live data.
    const space = await statfs(fdPath(parents.hardened.handle), { bigint: true });
    const required = bounded ? archive.info.size * 2n + 16n * 1024n * 1024n : 384n * 1024n * 1024n;
    if (space.bavail * space.bsize < required) throw unavailable();
    const created = await mkdtemp(join(fdPath(parents.hardened.handle), '.full-restore-review-'));
    createdScratch = true;
    const canonical = join(parents.hardened.canonical, basename(created));
    scratch = await privateDirectory(created, canonical, handles);
    const copy = join(scratch.canonical, archiveName);
    const digest = await trace('archive-ciphertext-copy',()=>copyCiphertext(archive, copy));
    if (completed && digest !== expected?.digest) throw unavailable();
    const sidecarBytes = await readPrivateBytes(sidecar);
    exactSidecar(sidecarBytes, archiveName, digest);
    await writeFile(copy + '.sha256', sidecarBytes, { flag: 'wx', mode: 0o600 });
    await trace('archive-copy-scope',()=>verifyRotationScope(root, lease, parents, [...directories, scratch!]));

    const { extracted, manifestHash } = await trace('archive-extract',()=>verifyExtracted(root, copy, keyBytes!, scratch!, runtime, bounded, expected?.manifestHash));
    if (bounded) {
      await assertCompletedWorkspacesClear(parents, backups, scratch);
      await trace('archive-extract-authority',()=>verifyReadbackAuthority(root, lease, authority));
    }
    // Re-check the exact identities after authentication, not merely a name or
    // checksum label. The fixture context is synthetic, never live owner proof.
    await trace('archive-source-readback',()=>recheckSourceBytes(archive, sidecar, key, archiveName, digest, keyBytes!));
    for (const source of sources) await verifyPrivateFile(source);
    if (JSON.stringify(await trace('archive-runtime-readback',()=>resolveApprovedRuntimeForHost(root))) !== JSON.stringify(runtime)) throw unavailable();
    await trace('archive-final-scope',()=>verifyRotationScope(root, lease, parents, [...directories, scratch!]));
    const preview: FullRestorePreview = Object.freeze({
      createdAt: new Date(extracted.manifest.createdAt).toISOString(),
      sizeBytes: Number(archive.info.size), appStatePartitions: extracted.manifest.personalBudgetState.budgets!.length,
      scope: 'all_actual_and_personal_budget',
    });
    const readback:Readback = { directories: [parents.local.info, parents.hardened.info, ...directories.map(item => item.info)],
      files: sources.map(source => source.info), digest, manifestHash, keyHash: createHash('sha256').update(keyBytes).digest('hex'), runtime, context: review.context };
    if(stage)await verifyCanonicalStage(root,lease,authority,stage,{readback,extracted,scratch,archive,sidecar,key,archiveName,digest,keyBytes,sources,runtime,parents,directories,backups});
    if (!rehearsal) return {preview,readback};
    const installationWitness=await verifyRehearsal(root,lease,authority,rehearsal,{readback,extracted,scratch,archive,sidecar,key,archiveName,digest,keyBytes,sources,runtime,parents,directories,backups});
    return {preview,readback,installationWitness};
  } finally {
    keyBytes?.fill(0);
    let retained = createdScratch && !scratch;
    // Only remove this exact newly created private scratch; preserve an
    // unknown/replaced path instead of deleting it by prefix or guess.
    if (scratch) {
      try {
        await trace('archive-scratch-cleanup',async()=>{await verifyDirectory(scratch!);
          await rm(scratch!.canonical, { recursive: true, force: false });});
      } catch { retained = true; }
    }
    try { await closeRotationHandles(handles); }
    finally { if (retained) throw new RetainedReviewScratchError(); }
  }
}
