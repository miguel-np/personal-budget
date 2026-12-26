export interface OwnerKernelIdentity { readonly dev: string; readonly ino: string }
declare const guardBrand: unique symbol;
export interface OwnerKernelGuard { readonly [guardBrand]: true }
export function assertOwnerKernelPrerequisite():Promise<void>;
export function acquireOwnerKernelGuard(root:string,lease:unknown):Promise<OwnerKernelGuard>;
export function acquireSyntheticOwnerKernelGuard(root:string,lease:unknown):Promise<OwnerKernelGuard>;
export function ownerKernelDescriptor(root:string,guard:unknown):Promise<{readonly fd:number;readonly identity:OwnerKernelIdentity}>;
export function verifyInheritedOwnerKernelGuard(root:string,identity:OwnerKernelIdentity):Promise<void>;
export function verifyInheritedSyntheticOwnerKernelGuard(root:string,identity:OwnerKernelIdentity):Promise<void>;
export function releaseOwnerKernelGuard(root:string,guard:unknown):Promise<void>;
export function assertOwnerKernelGuard(root:string,guard:unknown,synthetic:boolean,lease?:unknown):Promise<OwnerKernelIdentity>;
export function acquireKernelRecoveryProbe(root:string,identity:OwnerKernelIdentity,synthetic:boolean):Promise<OwnerKernelGuard|null>;
export function assertSyntheticKernelRoot(root:string):Promise<void>;
export function validKernelGuardIdentity(value:unknown):value is OwnerKernelIdentity;
