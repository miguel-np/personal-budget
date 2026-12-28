const operationIdPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
declare const holderBrand:unique symbol,gateBrand:unique symbol;
const gates=new WeakSet<object>();
export interface ApprovedMaintenanceClaim {readonly [holderBrand]:true}
export interface ApprovedMaintenanceOperationGate {
  readonly [gateBrand]:true;
  available():boolean;
  claim(kind:'create'|'restore-full',operationId:string):ApprovedMaintenanceClaim|null;
  finish(holder:unknown,success:boolean):void;
  sealForShutdown():void;
}
/** Synchronous parent-only mutual exclusion. A claim never grants restore
 * authority; each dispatcher still proves exact owner, IPC and data receipts. */
export function assertApprovedMaintenanceOperationGate(input:unknown):asserts input is ApprovedMaintenanceOperationGate{
  if(!input||typeof input!=='object'||!gates.has(input))throw Error('Exact shared maintenance operation gate unavailable.');
}
export function createApprovedMaintenanceOperationGate():ApprovedMaintenanceOperationGate {
  let active:ApprovedMaintenanceClaim|null=null,sealed=false;
  const seen=new Set<string>();
  const available=()=>!sealed&&!active;
  function claim(kind:'create'|'restore-full',operationId:string):ApprovedMaintenanceClaim|null{
    if(!available()||!['create','restore-full'].includes(kind)||!operationIdPattern.test(operationId)||seen.size>=128||seen.has(operationId))return null;
    seen.add(operationId);active=Object.freeze(Object.create(null)) as ApprovedMaintenanceClaim;return active;
  }
  function finish(holder:unknown,success:boolean):void{
    if(!active||active!==holder||typeof success!=='boolean')throw Error('Exact maintenance operation claim unavailable.');
    active=null;if(!success)sealed=true;
  }
  const gate=Object.freeze({available,claim,finish,sealForShutdown(){sealed=true;}}) as ApprovedMaintenanceOperationGate;
  gates.add(gate);return gate;
}
