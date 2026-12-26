import type { BigIntStats } from 'node:fs';
import type { OwnerKernelIdentity } from './maintenance-owner-kernel-lease.mjs';
export interface ApprovedOwnerMarkerV2 {
  readonly version:2;readonly ownerBootId:string;readonly imageId:string;readonly platform:'linux/amd64'|'linux/arm64';
  readonly guard:OwnerKernelIdentity;readonly ports:{readonly api:3000;readonly frontend:4173;readonly private:number};
}
export function parseApprovedOwnerRecord(value:unknown):ApprovedOwnerMarkerV2;
export function readApprovedOwnerMarkerSnapshot(root:string):Promise<{record:ApprovedOwnerMarkerV2;bytes:Buffer;identity:BigIntStats}>;
export function recheckApprovedOwnerMarker(root:string,snapshot:{record:ApprovedOwnerMarkerV2;bytes:Buffer;identity:BigIntStats}):Promise<ApprovedOwnerMarkerV2>;
export function assertApprovedOwnerMarker(root:string,ownerBootId:string,identity:{imageId:string;platform:string},expectedPrivatePort?:number):Promise<ApprovedOwnerMarkerV2>;
export function assertSyntheticKernelOwnerMarker(root:string,ownerBootId:string,identity:{imageId:string;platform:string},expectedPrivatePort?:number):Promise<ApprovedOwnerMarkerV2>;
