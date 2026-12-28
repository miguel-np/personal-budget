import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertApprovedMaintenanceOperationGate,createApprovedMaintenanceOperationGate } from '../../../scripts/approved-maintenance-operation-gate.js';

describe('shared parent maintenance operation claim',()=>{
  it('synchronously grants only one distinct operation and releases only its exact successful holder',()=>{
    const gate=createApprovedMaintenanceOperationGate(),id=randomUUID(),other=randomUUID();
    expect(()=>assertApprovedMaintenanceOperationGate({...gate})).toThrow();assertApprovedMaintenanceOperationGate(gate);
    const first=gate.claim('create',id);expect(first).not.toBeNull();expect(gate.available()).toBe(false);
    expect(gate.claim('restore-full',other)).toBeNull();expect(()=>gate.finish({},true)).toThrow();
    gate.finish(first,true);expect(gate.available()).toBe(true);
    expect(gate.claim('create',id)).toBeNull();const second=gate.claim('restore-full',other);expect(second).not.toBeNull();
    expect(()=>gate.finish(first,true)).toThrow();gate.finish(second,true);expect(gate.available()).toBe(true);
  });
  it('seals failure and shutdown permanently, never converts uncertain completion to permission',()=>{
    const gate=createApprovedMaintenanceOperationGate(),holder=gate.claim('restore-full',randomUUID());
    gate.finish(holder,false);expect(gate.available()).toBe(false);expect(gate.claim('create',randomUUID())).toBeNull();
    const closing=createApprovedMaintenanceOperationGate(),running=closing.claim('create',randomUUID());closing.sealForShutdown();
    expect(closing.available()).toBe(false);closing.finish(running,true);expect(closing.claim('restore-full',randomUUID())).toBeNull();
  });
});
