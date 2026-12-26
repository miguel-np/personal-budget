import { serveApprovedOwnedApiChild } from './maintenance-approved-api-child.mjs';

// Fixed child entry, not a package command or a user-selectable runtime mode.
// The approved parent must establish the owner marker and inherited kernel FD.
serveApprovedOwnedApiChild().catch(() => {
  process.stderr.write('No se pudo verificar el propietario de la API local.\n');
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
