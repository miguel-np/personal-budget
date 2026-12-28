import {observeRestoreProofStep as trace} from './restore-proof-diagnostics.mjs';
import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { assertApprovedRestoreOperationAuthority } from './approved-restore-review.js';
import { assertRestoreRenameCompilerPrerequisite, prepareApprovedRestoreRenameHelper } from './restore-rename-helper.mjs';
import { createApprovedRestoreJournal, planApprovedRestoreInstall, recordApprovedRestoreStaged, beginApprovedRestoreSwitch } from './approved-restore-journal.js';
import { publishApprovedRestoreSafety } from './actual-backup.js';
import { prepareApprovedRestoreInstallPlan } from './approved-restore-install-plan.js';
import { prepareApprovedRestoreStagedPlan } from './approved-restore-retained-stage.js';
import { runApprovedRestorePhysicalSwitch } from './approved-restore-move-completion.js';
import { prepareApprovedRestoreCacheEnrollment } from './approved-restore-cache-enrollment.js';
import type { CacheEnrollmentScope } from './approved-restore-cache-enrollment.js';
import { prepareApprovedRestoreStartupTransition, type StartupMarkerScope } from './approved-restore-startup-transition.js';
import { prepareApprovedRestoreStartupMarker, prepareApprovedRestoreRestartAdmission } from './approved-restore-startup-marker.js';
import { executeApprovedRestoreContainerStart } from './approved-restore-running-transition.js';
import { prepareApprovedRestoreInventoryProbe } from './approved-restore-inventory-probe.js';
import { prepareApprovedRestoreInventoryMarker } from './approved-restore-inventory-marker.js';
import { prepareApprovedRestoreApiPrebind, type ApprovedRestoreApiPrebind, type RestoreApiPrebindScope } from './approved-restore-api-prebind.js';

export type RestorePrebindPhase = 'safety-archiving' | 'verifying-source' | 'installing' | 'restarting';
export interface ApprovedRestorePrebindDispatch {
  readonly scope: RestoreApiPrebindScope;
  readonly prebindProof: ApprovedRestoreApiPrebind;
  readonly nativeHelper: unknown;
}

/** Fixed dormant continuation from the actual parent-issued paused restore
 * permit. The original owner lease remains held by the caller through the
 * subsequent fresh fenced child, history retirement and admission. No caller
 * roots/archives/commands, bypass hooks, release, retry or completion status.
 * Nothing attaches this continuation to production while that end is absent.
 * The phase sink is presentation only and never grants authority. On failure
 * preserve the exact journal, old roots, archives and any uncertain artifacts. */
export async function prepareApprovedRestorePrebindDispatch(
  root: string, lease: ActualRuntimeLockLease, permit: unknown, report: (phase: RestorePrebindPhase) => Promise<void>,
): Promise<ApprovedRestorePrebindDispatch> {
  await trace('prebind-authority',()=>assertApprovedRestoreOperationAuthority(root, lease, permit));
  await trace('prebind-compiler',()=>assertRestoreRenameCompilerPrerequisite());
  const journal = await trace('prebind-journal',()=>createApprovedRestoreJournal(root, lease, permit));
  await report('safety-archiving');
  const safety = await trace('prebind-safety',()=>publishApprovedRestoreSafety(root, lease, journal));
  await report('verifying-source');
  const nativeHelper = await trace('prebind-native-helper',()=>prepareApprovedRestoreRenameHelper(root, lease));
  const plan = await trace('prebind-plan',()=>prepareApprovedRestoreInstallPlan(root, lease, permit, journal, safety));
  await trace('prebind-record-plan',()=>planApprovedRestoreInstall(root, lease, journal, permit, safety, plan));
  const stage = await trace('prebind-stage',()=>prepareApprovedRestoreStagedPlan(root, lease, permit, journal, safety));
  await trace('prebind-record-stage',()=>recordApprovedRestoreStaged(root, lease, journal, permit, safety, stage));
  await report('installing');
  await trace('prebind-switch-intent',()=>beginApprovedRestoreSwitch(root, lease, journal, permit, safety, stage));
  const { preservationProof, completionProof } = await trace('prebind-physical-switch',()=>runApprovedRestorePhysicalSwitch(root, lease, permit, journal, safety, stage, nativeHelper));
  await report('restarting');
  const cacheScope: CacheEnrollmentScope = [root, lease, permit, journal, safety, stage, preservationProof, completionProof];
  const enrollment = await trace('prebind-cache',()=>prepareApprovedRestoreCacheEnrollment(...cacheScope));
  const transition = await trace('prebind-transition',()=>prepareApprovedRestoreStartupTransition(...cacheScope, enrollment));
  const startupScope: StartupMarkerScope = [...cacheScope, enrollment, transition];
  const startupMarker = await trace('prebind-startup-marker',()=>prepareApprovedRestoreStartupMarker(...startupScope));
  const admission = await trace('prebind-admission',()=>prepareApprovedRestoreRestartAdmission(...startupScope, startupMarker));
  const running = await trace('prebind-actual-start',()=>executeApprovedRestoreContainerStart(...startupScope, startupMarker, admission));
  const probe = await trace('prebind-inventory-probe',()=>prepareApprovedRestoreInventoryProbe(...startupScope, startupMarker, admission, running));
  const inventoryMarker = await trace('prebind-inventory-marker',()=>prepareApprovedRestoreInventoryMarker(...startupScope, startupMarker, admission, running, probe));
  const scope: RestoreApiPrebindScope = [...startupScope, startupMarker, admission, running, probe, inventoryMarker];
  Object.freeze(scope);
  const prebindProof = await trace('prebind-api',()=>prepareApprovedRestoreApiPrebind(...scope));
  return Object.freeze({ scope, prebindProof, nativeHelper });
}
