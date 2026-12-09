import { describe, expect, it } from 'vitest';
import { RequestAdmissionController } from '../src/request-admission.js';

describe('RequestAdmissionController', () => {
  it('admits requests up to the configured capacity and rejects excess without queuing', () => {
    const admission = new RequestAdmissionController(2);
    const first = admission.tryAcquire();
    const second = admission.tryAcquire();

    expect(first).toBeTypeOf('function');
    expect(second).toBeTypeOf('function');
    expect(admission.inFlightCount).toBe(2);
    expect(admission.tryAcquire()).toBeNull();
    expect(admission.inFlightCount).toBe(2);

    first?.();
    expect(admission.inFlightCount).toBe(1);
    expect(admission.tryAcquire()).toBeTypeOf('function');
  });

  it('makes release idempotent and restores capacity after completion', () => {
    const admission = new RequestAdmissionController(1);
    const release = admission.tryAcquire();

    expect(release).toBeTypeOf('function');
    expect(admission.tryAcquire()).toBeNull();

    release?.();
    release?.();

    expect(admission.inFlightCount).toBe(0);
    expect(admission.tryAcquire()).toBeTypeOf('function');
  });


  it('blocks new admissions and waits for existing requests before an exclusive transition', async () => {
    const admission = new RequestAdmissionController(2);
    const releaseFirst = admission.tryAcquire();
    const releaseSecond = admission.tryAcquire();
    let drained = false;
    const exclusive = admission.beginExclusive().then((release) => {
      drained = true;
      return release;
    });
    expect(admission.tryAcquire()).toBeNull();
    await Promise.resolve();
    expect(drained).toBe(false);
    releaseFirst?.();
    await Promise.resolve();
    expect(drained).toBe(false);
    releaseSecond?.();
    const releaseExclusive = await exclusive;
    expect(drained).toBe(true);
    expect(admission.tryAcquire()).toBeNull();
    releaseExclusive();
    expect(admission.tryAcquire()).toBeTypeOf('function');
  });

  it('releases the exclusive gate when draining admitted requests exceeds its timeout', async () => {
    const admission = new RequestAdmissionController(2);
    const release = admission.tryAcquire();
    await expect(admission.beginExclusive(5)).rejects.toThrow('Timed out waiting');
    expect(admission.tryAcquire()).toBeTypeOf('function');
    release?.();
  });

  it('rejects invalid capacity at construction', () => {
    for (const value of [0, -1, 1.5, 129, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new RequestAdmissionController(value)).toThrow(RangeError);
    }
  });
});
