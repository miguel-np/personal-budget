import { localAccessChallenge } from '@personal-budget/app-config/local-access';

export type EnvironmentValues = Record<string, string>;
export function parseDotEnv(source: string): EnvironmentValues {
  const values: EnvironmentValues = {};
  for (const sourceLine of source.split(/\r?\n/)) {
    const line = sourceLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2] ?? '';
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();
    values[match[1]!] = value;
  }
  return values;
}
function versionParts(version: string): [number, number, number] | null {
  const match = version.trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
export function supportsNpmVersion(version: string): boolean {
  const parts = versionParts(version);
  if (!parts) return false;
  const [major, minor, patch] = parts;
  return major === 12 && (minor > 2 || (minor === 2 && patch >= 3));
}
export function safeConfigFailure(error: unknown): string {
  const candidate = error as { issues?: readonly { path?: readonly (string | number)[] }[] };
  const keys = [...new Set((candidate?.issues ?? []).map((issue) => issue.path?.[0]).filter((key): key is string => typeof key === 'string'))].sort();
  if (!keys.length) return 'Configuración inválida. Revisa las variables documentadas en .env.example; no se muestran valores ni secretos.';
  return 'Configuración inválida. Revisa estas variables: ' + keys.join(', ') + '. No se muestran sus valores.';
}

export function diagnoseFrontend(
  response: Pick<Response, 'status' | 'headers'> | null,
  expectsAuthentication: boolean,
): { severity: 'OK' | 'AVISO'; detail: string } {
  if (response?.status === 401 && response.headers.get('www-authenticate') === localAccessChallenge) {
    return expectsAuthentication
      ? { severity: 'OK', detail: 'frontend local disponible; solicita la credencial' }
      : { severity: 'AVISO', detail: 'el frontend solicita la credencial; revisa APP_ACCESS_TOKEN y reinicia web y API si no coincide' };
  }
  if (response?.status === 200) {
    return expectsAuthentication
      ? { severity: 'AVISO', detail: 'el frontend responde sin pedir la credencial; revisa APP_ACCESS_TOKEN y reinicia web y API' }
      : { severity: 'OK', detail: 'frontend local disponible' };
  }
  return { severity: 'AVISO', detail: 'no se pudo confirmar la disponibilidad del frontend; comprueba npm run start:local' };
}
