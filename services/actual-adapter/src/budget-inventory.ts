import type {ActualApiContract} from './actual-api-contract.js';
import {listLocalBudgetRecords} from './existing-budget-download.js';
import {readVerifiedRestoreInventory} from './restore-server-inventory.js';
/** Normal installations retain existing local-only discovery. Only the
 * verified restored split-cache workflow explicitly asks for authenticated
 * remote choices, because an absent former budget has no local copy yet. */
export async function listBudgetInventory(api:ActualApiContract,verifiedRemote:boolean){
  if(verifiedRemote)return (await readVerifiedRestoreInventory(api)).map(row=>({cloudFileId:row.fileId,syncId:row.groupId,name:row.name}));
  return listLocalBudgetRecords(api);
}
