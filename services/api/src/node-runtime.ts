import { readFileSync } from 'node:fs';

function stableVersion(value: string) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value.trim());
  if (!match) return null;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major !== undefined && minor !== undefined && patch !== undefined
    && [major, minor, patch].every(Number.isSafeInteger) ? { major, minor, patch } : null;
}

function readNodePin(): string {
  try {
    return readFileSync(new URL('../../../.nvmrc', import.meta.url), 'utf8');
  } catch {
    return '';
  }
}

export function nodeRuntimeFailure(current: string, pin = readNodePin()): string | undefined {
  const required = stableVersion(pin);
  if (!required) return 'No se pudo verificar la versión requerida de Node.js. Abre una copia completa del proyecto y revisa .nvmrc.';
  const actual = stableVersion(current);
  if (actual && actual.major === required.major && (actual.minor > required.minor ||
      (actual.minor === required.minor && actual.patch >= required.patch))) return undefined;
  return 'Necesitas Node.js ' + [required.major, required.minor, required.patch].join('.') +
    ' o una versión estable posterior de la serie ' + required.major + '.x. Activa la versión de .nvmrc con nvm install y nvm use, y vuelve a arrancar.';
}
