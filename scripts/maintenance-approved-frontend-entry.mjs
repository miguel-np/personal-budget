import { serveApprovedOwnedFrontendChild } from './maintenance-approved-frontend-child.mjs';

// Fixed child entry. No listener or forwarding before approval/FD/IPC checks.
serveApprovedOwnedFrontendChild().catch(() => {
  process.stderr.write('No se pudo verificar el propietario del frontend local.\n');
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
