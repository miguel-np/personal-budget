import { useConfirm } from './ConfirmDialog.js';
import { SetupGate } from './SetupGate.js';

export function AppContainer() {
  const { confirm } = useConfirm();
  return <SetupGate confirm={confirm} />;
}
