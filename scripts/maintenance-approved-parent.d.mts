/** Internal parent used by the fixed approved launcher. */
export function launchApprovedOwnedRuntime():Promise<{
  readonly ports:{readonly api:number;readonly frontend:number;readonly private:number};
  readonly childExit:Promise<void>;
  shutdown():Promise<void>;
}>;

/** Guarded disposable published acceptance, not ordinary runtime startup. */
export function launchApprovedRestoreAcceptanceRuntime():Promise<Awaited<ReturnType<typeof launchApprovedOwnedRuntime>>&{
  observeRetentionForAcceptance(candidate:string,survivor:string):ReturnType<typeof import('./approved-retention-acceptance.js').observeApprovedRetentionForAcceptance>;
}>;
