export function restoreProofErrorKind(error:unknown):string;
export function withRestoreProofDiagnostics<T>(action:()=>T,sink?:(event:Readonly<Record<string,unknown>>)=>void):T;
export function recordRestoreProofMetric(name:'kernel-prerequisite'|'kernel-program'|'package-query'|'owner-lock'|'docker-command',elapsedMs:number):void;
export function observeRestoreProofStep<T>(step:string,action:()=>Promise<T>,move?:number):Promise<T>;
export function restoreAcceptanceEvent(stage:string,response?:{status:number;body?:{error?:{code:string};data?:unknown}}):Record<string,unknown>;
export function recordRestoreProofStatus(status:unknown):void;
export function completedRestoreSteps(id:string):number;
export function trackRestoreOperation<T>(id:string,action:()=>Promise<T>,sink?:(event:Readonly<Record<string,unknown>>)=>void):Promise<T>;
