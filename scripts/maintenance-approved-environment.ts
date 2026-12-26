import { assertNoRuntimeEnvironmentOverrides } from './actual-runtime-preflight.js';

const criticalEnvironment = ['APP_ACCESS_TOKEN', 'APP_MAGICDNS_ORIGIN', 'APP_ALLOWED_ORIGINS'] as const;

/** The owned child must independently read the approved file. Exporting its
 * protected keys as process variables would correctly trigger the runtime's
 * override rejection before the child can verify that file and policy. */
export function approvedOwnedChildEnvironment(values:Readonly<Record<string,string>>, inherited:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv {
  assertNoRuntimeEnvironmentOverrides(inherited);
  if(criticalEnvironment.some(name=>inherited[name]!==undefined&&inherited[name]!==values[name])||
     inherited.DEBUG||inherited.NODE_DEBUG||inherited.NODE_DEBUG_NATIVE){
    throw Error('No se pudo verificar el arranque supervisado de Personal Budget. Conserva los archivos existentes.');
  }
  return {...inherited,PERSONAL_BUDGET_RUNTIME_MODE:'approved'};
}

/** Only after the child has read/verified the canonical local configuration,
 * construct the normal API launch arguments, never mutate process.env. */
export function approvedOwnedRuntimeEnvironment(values:Readonly<Record<string,string>>, inherited:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv {
  return {...values,...approvedOwnedChildEnvironment(values,inherited)};
}
