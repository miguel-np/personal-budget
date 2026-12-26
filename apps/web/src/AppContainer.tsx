import { useConfirm } from './ConfirmDialog.js';
import { SetupGate } from './SetupGate.js';
import { BackupOperationProvider, BackupRecoveryScreen, useBackupOperation } from './BackupOperation.js';

function AppEntry() {
  const { confirm } = useConfirm();
  const operation = useBackupOperation();
  return operation.recovered ? <BackupRecoveryScreen /> : <SetupGate confirm={confirm} onMaintenance={operation.observeMaintenance} />;
}
export function AppContainer() {
  return <BackupOperationProvider><AppEntry /></BackupOperationProvider>;
}
