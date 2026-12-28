#!/usr/bin/env bash
# Entry point for the Windows shortcuts and Linux installations.
set -e
cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
case "${1:-}" in
  instalar)
    printf 'Solo para instalaciones nuevas. ¿Preparar e inicializar Personal Budget? [s/N] '
    read -r answer
    [[ "$answer" == s || "$answer" == S ]] || exit 1
    bash scripts/setup-local.sh --new-first-install
    ;;
  abrir|diagnostico|restaurar) ;;
  *) echo 'Usa abrir, instalar, restaurar o diagnostico.' >&2; exit 2 ;;
esac
if [[ "$(node --version 2>/dev/null)" != "v$(<.nvmrc)" ]]; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  [[ -s "$NVM_DIR/nvm.sh" ]] || { echo 'Falta nvm. Consulta docs/installation.md.' >&2; exit 1; }
  . "$NVM_DIR/nvm.sh" --no-use
  nvm use
fi
if [[ "$1" == restaurar ]]; then exec node --import tsx scripts/actual-backup.ts guided-restore; fi
if [[ "$1" == diagnostico ]]; then exec npm run doctor; fi
if [[ "$1" == instalar ]]; then
  npm run actual:start -- --initialize-fresh
else
  npm run actual:start || { echo 'Comprueba Docker Desktop y ejecuta el diagnóstico. Conserva tus datos.' >&2; exit 1; }
fi
printf '\nCuando termine el arranque, abre http://127.0.0.1:4173 en tu navegador.\n'
exec npm run start:local
