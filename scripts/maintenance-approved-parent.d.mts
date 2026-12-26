/** Internal approved parent; no user-serving entry point yet. */
export function launchApprovedOwnedRuntime():Promise<{
  readonly ports:{readonly api:number;readonly frontend:number;readonly private:number};
  readonly childExit:Promise<void>;
  shutdown():Promise<void>;
}>;
