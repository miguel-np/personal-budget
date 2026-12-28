import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import type { OwnerKernelGuard } from '../../../scripts/maintenance-owner-kernel-lease.mjs';
import { admitFinishedApprovedRestore, discardFinishedApprovedRestore, finishApprovedRestoreUnderOriginalLease } from '../../../scripts/approved-restore-retirement-dispatch.js';

const h = vi.hoisted(() => {
  const calls: { name: string; args: unknown[] }[] = [];
  const tokens = Object.fromEntries(['permit', 'journal', 'safety', 'stage', 'preserved', 'completed', 'enrollment', 'transition', 'startup', 'admission', 'running', 'probe', 'inventory', 'prebind', 'helper', 'topology', 'markers', 'history', 'retiredProof'].map(key => [key, Object.freeze({ key })]));
  const root = 'synthetic-restore-root';
  const oldLease = Object.freeze({ oldLease: true });
  const freshLease = Object.freeze({ freshLease: true });
  const scope = Object.freeze([root, oldLease, ...['permit', 'journal', 'safety', 'stage', 'preserved', 'completed', 'enrollment', 'transition', 'startup', 'admission', 'running', 'probe', 'inventory'].map(key => tokens[key])]);
  let failure = '', runtime = 'configured';
  const action = (name: string, value?: unknown) => vi.fn(async (...args: unknown[]) => {
    calls.push({ name, args });
    if (failure === name) throw new Error('injected ' + name);
    return value;
  });
  const topology = vi.fn((...args: unknown[]) => {
    calls.push({ name: 'topology', args });
    if (failure === 'topology') throw new Error('injected topology');
    return tokens.topology;
  });
  const ready = vi.fn(async (...args: unknown[]) => {
    calls.push({ name: 'ready', args });
    if (failure === 'ready') throw new Error('injected ready');
    return { status: runtime };
  });
  const controller = Object.freeze({ fence: action('controller-fence') });
  const api = Object.freeze({ fence: action('api-fence'), abandon: action('api-abandon') });
  const fenceAdmitted=vi.fn(async(exactController:unknown,exactApi:unknown)=>{expect(exactController).toBe(controller);expect(exactApi).toBe(api);await api.fence();await api.abandon();calls.push({name:'admitted-child-disconnect',args:[]});});
  return { calls, tokens, root, oldLease, freshLease, scope, topology, ready, action, api, controller, fenceAdmitted, failAt: (name: string) => { failure = name; }, setRuntime: (status: string) => { runtime = status; } };
});
vi.mock('../../../scripts/approved-restore-prebind-dispatch.js', () => ({ prepareApprovedRestorePrebindDispatch: h.action('prepare', { scope: h.scope, prebindProof: h.tokens.prebind, nativeHelper: h.tokens.helper }) }));
vi.mock('../../../scripts/maintenance-owned-children.mjs', () => ({ launchApprovedRestoredApiChild: h.action('launch', h.controller), readApprovedRestoredApiTopologyProof: h.topology, assertApprovedRestoredApiFenced: h.ready, admitApprovedRestoredApi: h.action('admit', h.api), fenceAdmittedRestoredApi:h.fenceAdmitted }));
vi.mock('../../../scripts/approved-restore-fenced-ready-markers.js', () => ({ prepareApprovedRestoreFencedReadyMarkers: h.action('markers', h.tokens.markers) }));
vi.mock('../../../scripts/approved-restore-history-retirement.js', () => ({ prepareApprovedRestoreHistoryRetirement: h.action('history', h.tokens.history), relocateApprovedRestorePreservation: h.action('relocate'), retireApprovedRestoreHistory: h.action('retire'), prepareApprovedRestoreRetiredAdmission: h.action('retiredProof', h.tokens.retiredProof) }));
vi.mock('../../../scripts/approved-restore-inventory-probe.js', () => ({ releaseApprovedRestoreInventoryProbe: h.action('probe-release') }));
vi.mock('../../../scripts/restore-rename-helper.mjs', () => ({ releaseApprovedRestoreRenameHelper: h.action('helper-release') }));
vi.mock('../../../scripts/approved-restore-running-transition.js', () => ({ releaseApprovedRestoreRetiredMount: h.action('mount-release') }));
const original = h.oldLease as unknown as ActualRuntimeLockLease;
const fresh = h.freshLease as unknown as ActualRuntimeLockLease;
const guard = Object.freeze({}) as OwnerKernelGuard;
const report = async () => undefined;
const oldOrder = ['prepare', 'launch', 'topology', 'ready', 'markers', 'history', 'relocate', 'retire', 'retiredProof', 'probe-release', 'helper-release'];
const names = () => h.calls.map(call => call.name);
const finish = () => finishApprovedRestoreUnderOriginalLease(h.root, original, h.tokens.permit, guard, report);

beforeEach(() => { h.calls.length = 0; h.failAt(''); h.setRuntime('configured'); });
describe('dormant postbind continuation', () => {
  it('retains the old lease and exact scope until durable retirement, then admits on a distinct lease', async () => {
    const handoff = await finish();
    expect(names()).toEqual(oldOrder);
    expect(h.calls[0]?.args).toEqual([h.root, original, h.tokens.permit, report]);
    expect(h.calls[1]?.args).toEqual([h.scope, h.tokens.prebind, guard]);
    const args = [h.scope, h.tokens.prebind, h.controller, h.tokens.topology, h.tokens.markers, h.tokens.history];
    for (const step of ['relocate', 'retire', 'retiredProof']) expect(h.calls.find(call => call.name === step)?.args).toEqual(args);
    expect(h.calls.find(call => call.name === 'probe-release')?.args).toEqual(h.scope.slice(0, -1));
    expect(h.calls.find(call => call.name === 'helper-release')?.args).toEqual([h.root, original, h.tokens.helper]);
    expect(Object.keys(handoff)).toEqual([]);
    const result = await admitFinishedApprovedRestore(h.root, fresh, handoff);
    expect(result).toEqual({ api: h.api, controller: h.controller, runtime: 'available' });
    expect(names()).toEqual([...oldOrder, 'admit', 'mount-release']);
    expect(h.calls.at(-2)?.args).toEqual([h.root, fresh, h.tokens.retiredProof, h.controller]);
    expect(h.calls.at(-1)?.args).toEqual([args]);
  });
  it('rejects forged, foreign-root, old-lease and reused handoffs without admission', async () => {
    const handoff = await finish();
    await expect(admitFinishedApprovedRestore(h.root, fresh, {})).rejects.toThrow();
    await expect(admitFinishedApprovedRestore('foreign', fresh, handoff)).rejects.toThrow();
    await expect(admitFinishedApprovedRestore(h.root, original, handoff)).rejects.toThrow();
    expect(names()).toEqual(oldOrder);
    await admitFinishedApprovedRestore(h.root, fresh, handoff);
    await expect(admitFinishedApprovedRestore(h.root, fresh, handoff)).rejects.toThrow();
    expect(names()).toEqual([...oldOrder, 'admit', 'mount-release']);
  });
  it('discards the exact retained fenced controller once if the original lease cannot be safely released or a fresh lease cannot start',async()=>{
    const handoff=await finish();
    await expect(discardFinishedApprovedRestore('foreign',handoff)).rejects.toThrow();
    await discardFinishedApprovedRestore(h.root,handoff);
    expect(names()).toEqual([...oldOrder,'controller-fence']);
    await expect(discardFinishedApprovedRestore(h.root,handoff)).rejects.toThrow();
    await expect(admitFinishedApprovedRestore(h.root,fresh,handoff)).rejects.toThrow();
    expect(names()).toEqual([...oldOrder,'controller-fence']);
  });
  it('preserves explicit selection_required rather than reporting a selected budget', async () => {
    h.setRuntime('budget_selection_required');
    const handoff = await finish();
    expect((await admitFinishedApprovedRestore(h.root, fresh, handoff)).runtime).toBe('selection_required');
  });
  it.each(oldOrder)('stops at failure %s and fences only a known new controller', async failure => {
    h.failAt(failure);
    await expect(finish()).rejects.toThrow('injected ' + failure);
    const at = oldOrder.indexOf(failure);
    expect(names()).toEqual([...oldOrder.slice(0, at + 1), ...(at > 1 ? ['controller-fence'] : [])]);
  });
  it('consumes handoff on admission failure, never retries, and fences the still-restored controller', async () => {
    const handoff = await finish(); h.failAt('admit');
    await expect(admitFinishedApprovedRestore(h.root, fresh, handoff)).rejects.toThrow('injected admit');
    await expect(admitFinishedApprovedRestore(h.root, fresh, handoff)).rejects.toThrow();
    expect(names()).toEqual([...oldOrder, 'admit', 'controller-fence']);
  });
  it('fences and abandons the adopted operational API if mount release fails, without replay', async () => {
    const handoff = await finish(); h.failAt('mount-release');
    await expect(admitFinishedApprovedRestore(h.root, fresh, handoff)).rejects.toThrow('injected mount-release');
    await expect(admitFinishedApprovedRestore(h.root, fresh, handoff)).rejects.toThrow();
    expect(names()).toEqual([...oldOrder, 'admit', 'mount-release', 'api-fence', 'api-abandon','admitted-child-disconnect']);
  });
});
