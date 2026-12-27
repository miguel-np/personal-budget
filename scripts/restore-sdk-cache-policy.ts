import { APP_STATE_FILE_NAMES } from './backup-restore.js';
import type { RestoreTree } from './restore-tree-witness.js';

const allowedLegacyFiles=new Set<string>(APP_STATE_FILE_NAMES.filter(name=>name!=='statement-inbox.json'));
const documentPath=/^documents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:pdf|jpg|png)$/u;
const unavailable=()=>Error('Restored SDK cache is not pristine. Preserve the prior cache and all copies; do not start Actual or Personal Budget.');

/**
 * ACTUAL_DATA_DIR is the pinned SDK document directory. The SDK enumerates
 * arbitrary immediate children and reads <child>/metadata.json, then can
 * load/sync a matching local group instead of downloading the restored
 * remote budget. A denylist of known cache names is therefore insufficient.
 *
 * The new active directory may contain only selected, canonically validated
 * Personal Budget legacy state and indexed documents. The complete prior
 * legacy root (including every unmanaged cache/file) is preserved separately.
 * This shape check supplements, never replaces, authenticated manifest and
 * exact physical/content witness verification.
 */
export function assertPristineRestoreSdkCache(tree:RestoreTree):void{
  if(tree.get('')?.type!=='directory'||tree.get('documents')?.type!=='directory')throw unavailable();
  for(const [path,entry] of tree){
    if(path===''||path==='documents')continue;
    if(entry.type!=='file'||(!allowedLegacyFiles.has(path)&&!documentPath.test(path)))throw unavailable();
  }
}
