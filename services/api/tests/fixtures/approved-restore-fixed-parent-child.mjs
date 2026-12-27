import Fastify from 'fastify';
import { serveOwnedApiChild } from '../../../../scripts/maintenance-owned-api-lifecycle.mjs';
import { serveOwnedFrontendChild } from '../../../../scripts/maintenance-frontend-ipc.mjs';
import { startOwnedFrontend } from '../../../../scripts/maintenance-owned-frontend.mjs';

// Static disposable IPC fixture. All values from the parent are data, never
// evaluated as code or used to select an executable or imported module.
const [mode, portText, ...args] = process.argv.slice(2);
const port = Number(portText);
if (!Number.isSafeInteger(port) || port < 1 || port > 65_535 || String(port) !== portText) throw Error('Invalid fixture port');
const hash = /^[a-f0-9]{64}$/u;

function makeApp(trusted, contextKey, movementContext) {
  const app = Fastify({serverFactory:trusted.serverFactory});
  trusted.installOuterAdmission(app);
  trusted.onMovementContext(()=>movementContext);
  app.get('/health',async()=>({status:'ok',service:'personal-budget-api'}));
  return {app,budgetContext:{getActiveBudgetKey:()=>contextKey,firstBudgetCreationPending:async()=>false},close:()=>app.close()};
}
const forbidden = async()=>{throw Error('ordinary forbidden');};

function ordinary() {
  const [contextKey,movementContext]=args;
  if(args.length!==2||!hash.test(contextKey)||!hash.test(movementContext)) throw Error('Invalid ordinary fixture arguments');
  serveOwnedApiChild(async trusted=>{
    const result=makeApp(trusted,contextKey,movementContext);
    result.app.get('/api/v1/budgets',async()=>({movementContext}));
    return {...result,budgetContext:{...result.budgetContext,refreshBudgets:async()=>[{key:contextKey}]}};
  },port);
}
function frontend() {
  if(args.length!==1||!args[0])throw Error('Invalid frontend fixture arguments');
  const [webRoot]=args;
  serveOwnedFrontendChild(options=>startOwnedFrontend({...options,webRoot}),port);
}
function restored() {
  const inventoryKeys=args.length===1?JSON.parse(args[0]):null;
  if(!Array.isArray(inventoryKeys)||inventoryKeys.length!==1||!inventoryKeys.every(key=>typeof key==='string'&&hash.test(key))) throw Error('Invalid restored fixture arguments');
  serveOwnedApiChild(forbidden,port,async(trusted,_owner,grant)=>{
    const result=makeApp(trusted,null,null);
    result.app.get('/api/v1/accounts',async()=>({data:[]}));
    return {...result,admitRestored:async()=>{},restoredReadiness:{contextKey:null,status:'budget_selection_required',cacheLocalId:null,
      assertCacheState:async()=>{},inventoryDigest:grant.inventoryDigest,inventoryKeys}};
  });
}
function policy() {
  if(args.length!==0)throw Error('Invalid policy fixture arguments');
  serveOwnedApiChild(forbidden,port,undefined,async(trusted,_owner,receipt)=>{
    if(receipt.kind!=='restored-cache-policy')throw Error('wrong receipt');
    return makeApp(trusted,null,null);
  });
}
switch(mode){
case 'ordinary': ordinary();break;
case 'frontend': frontend();break;
case 'restored': restored();break;
case 'policy': policy();break;
default: throw Error('Invalid fixed parent fixture mode');
}
