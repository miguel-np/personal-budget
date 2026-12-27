import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const token = 'a'.repeat(64), origin = 'http://127.0.0.1:4173';
export const bearer = 'Bearer ' + token, basic = 'Basic ' + Buffer.from('budget:' + token).toString('base64');
export const uri = (path: string) => pathToFileURL(resolve(path)).href;
const contextFor = (id: string) => createHash('sha256').update('personal-budget:actual:').update(id).digest('hex');
export const budgetAKey = contextFor('synthetic-child-a'), budgetBKey = contextFor('synthetic-child-b');

export function childSource(root: string, delayedStart = false, allowedOrigin = origin, listenPort = 0, preselected = false, withRestore=false) {
  return `
    import {buildApp} from ${JSON.stringify(uri('services/api/src/app.ts'))};
    import {BudgetContextManager} from ${JSON.stringify(uri('services/api/src/budget-context.ts'))};
    import {StatementDirectory} from ${JSON.stringify(uri('services/api/src/statement-files.ts'))};
    import {createOwnedBackupChildIpc} from ${JSON.stringify(uri('scripts/maintenance-backup-ipc.mjs'))};
    import {createOwnedRestoreChildIpc} from ${JSON.stringify(uri('scripts/maintenance-restore-ipc.ts'))};
    import {parseBackupCreationAuthority,parseBackupCreationReservation} from ${JSON.stringify(uri('services/api/src/backup-creation.ts'))};
    import {readBackupCreationFilesystem} from ${JSON.stringify(uri('services/api/src/backup-creation-filesystem.ts'))};
    import {readBackupInventory} from ${JSON.stringify(uri('services/api/src/backup-inventory.ts'))};
    import {serveOwnedApiChild} from ${JSON.stringify(uri('scripts/maintenance-owned-api-lifecycle.mjs'))};
    const root=${JSON.stringify(root)};
    const {join}=await import('node:path');
    const budgets=[
      {cloudFileId:'synthetic-child-a',syncId:'synthetic-syn-a',name:'Synthetic A'},
      {cloudFileId:'synthetic-child-b',syncId:'synthetic-syn-b',name:'Synthetic B'}
    ];
    let hold=null;
    process.on('message',message=>{
      if(message.kind==='fixture-hold') hold=Promise.withResolvers();
      if(message.kind==='fixture-release') hold?.resolve();
    });
    const originalClose=StatementDirectory.prototype.close;
    StatementDirectory.prototype.close=async function(){await originalClose.call(this);if(process.connected)process.send({kind:'fixture-inbox-closed'});};
    function createAdapter(id){
      return {isConfigured:Boolean(id),
        async listLocalBudgets(){return budgets;},
        async getSetupInfo(){const budget=budgets.find(item=>item.syncId===id);return {activeBudgetName:budget?.name??null,budgetNameAvailable:Boolean(budget),actualDefaultCurrencyCode:'EUR',serverVersion:'26.12.0',lastSuccessfulSyncAt:null};},
        async close(){if(process.connected)process.send({kind:'fixture-sdk-closed',id:id??null});},
        async listAccounts(){if(hold){if(process.connected)process.send({kind:'fixture-held'});await hold.promise;hold=null;}return [{id:'synthetic-account',name:'Synthetic',currencyCode:'EUR',closed:false,offBudget:false,currentBalanceMinor:42}];}
      };
    }
    serveOwnedApiChild(async (trustedRuntime,ownership)=>{
      const backupIpc=createOwnedBackupChildIpc({ownerBootId:ownership.ownerBootId,apiBootId:ownership.bootId,
        parseAuthority:parseBackupCreationAuthority,parseReservation:parseBackupCreationReservation,readFilesystem:()=>readBackupCreationFilesystem(root)});
      const restoreIpc=${JSON.stringify(withRestore)}?createOwnedRestoreChildIpc({ownerBootId:ownership.ownerBootId,apiBootId:ownership.bootId}):null;
      const context=new BudgetContextManager({serverURL:'http://127.0.0.1:9',cacheDirectory:join(root,'cache'),stateDirectory:join(root,'state'),legacyStateDirectory:join(root,'cache'),createAdapter});
      await context.initialize();
      if(${preselected}){await context.refreshBudgets();await context.switchBudget(context.listBudgets()[0].key);}
      if(${delayedStart}) { if(process.connected)process.send({kind:'fixture-start-held'}); await new Promise(resolve=>setTimeout(resolve,150)); }
      const paths={environment:'production',host:'127.0.0.1',port:3000,apiMaxInFlightRequests:96,logLevel:'silent',actualServerURL:'http://127.0.0.1:9',
        appStateDir:join(root,'state'),actualCacheDir:join(root,'cache'),actualDataDir:join(root,'state'),localAccessToken:${JSON.stringify(token)},allowedOrigins:[${JSON.stringify(allowedOrigin)}],
        statementInboxFolders:[join(root,'inbox')],budgetCurrency:'EUR',ollamaBaseURL:'http://127.0.0.1:9',aiEnabled:false,aiCategoryClassificationEnabled:false,aiCategoryClassificationIncludePayee:false,
        ollamaTimeoutMs:1000,aiMaxContextChars:4096,openAiMaxRequestsPerMinute:10,webSearchEnabled:false,webSearchBaseURL:'http://127.0.0.1:9',
        webSearchTimeoutMs:1000,webSearchMaxResults:3,webSearchMaxQueryChars:300,webSearchMaxResponseBytes:131072};
      const config=Object.create(paths,{actualDataDir:{enumerable:true,get:()=>context.getStateDirectory()}});
      const app=await buildApp({repository:context.repository,config,budgetContext:context,trustedRuntime:{...trustedRuntime,backupCreation:backupIpc.runtime},backupInventory:()=>readBackupInventory(root),activeBudgetMetadata:async()=>{await context.refreshBudgets();return context.getSetupInfo();}});
      let closing;
      return {app,config,budgetContext:context,close(){backupIpc.close();restoreIpc?.close();closing??=app.close().then(()=>context.close());return closing;}};
    },${listenPort});
  `;
}

export async function reserveFixturePort(): Promise<number> {
  const listener=createServer();
  listener.listen({host:'127.0.0.1',port:0});await once(listener,'listening');
  const port=(listener.address() as {port:number}).port;
  await new Promise<void>(resolve=>listener.close(()=>resolve()));
  return port;
}
