/** Internal parent used by the fixed approved launcher. */
export function launchApprovedOwnedRuntime():Promise<{
  readonly ports:{readonly api:number;readonly frontend:number;readonly private:number};
  readonly childExit:Promise<void>;
  shutdown():Promise<void>;
}>;
