import { App } from './App.js';
import { useConfirm } from './ConfirmDialog.js';

export function AppContainer() {
  const { confirm } = useConfirm();
  return <App confirm={confirm} />;
}
