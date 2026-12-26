#!/usr/bin/env bash
# Prepares a local WSL checkout without starting services or touching budget data.
set -e
fail() { printf '\nNo se pudo continuar: %s\n' "$1" >&2; exit 1; }
step() { printf '\n%s\n' "$1"; }
prepare_args=()
if [[ "$#" == 1 && "$1" == --new-first-install ]]; then
  prepare_args=(--prepare-fresh-initialization)
elif [[ "$#" != 0 ]]; then
  fail 'Opción no válida. Usa --new-first-install solo para una instalación completamente nueva.'
fi

cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
case "$PWD" in
  /mnt/[a-z]|/mnt/[a-z]/*)
    fail 'Guarda el proyecto en tu carpeta Linux de Ubuntu (por ejemplo, ~/projects), no en una unidad de Windows.' ;;
esac
[[ -f .nvmrc && -f package.json && -f package-lock.json && -f .env.example ]] ||
  fail 'Abre esta guía desde una copia completa del repositorio.'
node_target=$(<.nvmrc)

[[ ! -L .env && ( ! -e .env || -f .env ) ]] ||
  fail 'Conserva .env: no es un archivo normal.'
[[ ! -L .local && ( ! -e .local || -d .local ) ]] ||
  fail 'Conserva .local: no es una carpeta normal.'
if [[ "${#prepare_args[@]}" != 0 && ( -e .env || -v ACTUAL_SERVER_PASSWORD ) ]]; then
  fail 'La primera instalación requiere una configuración nueva sin contraseña exportada. Conserva .env y .local.'
fi
if [[ -f .env && ! -f .local/hardened/.prepared-runtime.json ]]; then
  fail 'Se ha encontrado una instalación anterior. Conserva .env, .local y tus copias; no se realizará una migración automática.'
fi
if env | grep -Eq '^(DOCKER_|COMPOSE_)'; then
  fail 'Elimina las variables de entorno Docker/Compose personalizadas antes de continuar.'
fi

step '[1/4] Comprobar Docker en Ubuntu'
command -v docker >/dev/null || fail 'Inicia Docker Desktop y activa la integración con tu distribución WSL2.'
timeout 15s docker --context default compose version >/dev/null 2>&1 ||
  fail 'Docker Compose no está disponible. Habilita la integración WSL2 de Docker Desktop o instala el complemento Compose de Docker Engine.'
docker_context=$(timeout 15s docker context show 2>/dev/null) ||
  fail 'No se pudo comprobar el contexto de Docker.'
[[ "$docker_context" == default ]] || fail 'Selecciona el contexto local default de Docker.'
docker_endpoint=$(timeout 15s docker context inspect default --format '{{.Endpoints.docker.Host}}' 2>/dev/null) ||
  fail 'No se pudo comprobar el contexto de Docker.'
[[ "$docker_endpoint" == unix:///var/run/docker.sock ]] ||
  fail 'Docker no apunta al motor local aprobado de Ubuntu.'
timeout 15s docker --context default info >/dev/null 2>&1 ||
  fail 'Docker no responde. Abre Docker Desktop, espera a que arranque y vuelve a ejecutar este comando.'
printf 'Docker local está disponible.\n'

load_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  [[ -s "$NVM_DIR/nvm.sh" ]] ||
    fail 'Instala nvm siguiendo docs/installation.md, abre Ubuntu de nuevo y repite este comando.'
  # shellcheck source=/dev/null
  . "$NVM_DIR/nvm.sh" --no-use || fail 'No se pudo cargar nvm. Revisa su instalación y vuelve a abrir Ubuntu.'
}

step '[2/4] Preparar las versiones fijadas de Node.js y npm'
if [[ "$(node --version 2>/dev/null)" != "v$node_target" ]]; then
  load_nvm
  nvm install "$node_target" || fail 'nvm no pudo instalar Node.js. Comprueba tu conexión y repite este comando.'
  nvm use "$node_target" || fail 'nvm no pudo activar Node.js. Ejecuta nvm use y repite este comando.'
fi
[[ "$(node --version 2>/dev/null)" == "v$node_target" ]] ||
  fail 'La versión activa de Node.js no coincide con .nvmrc.'
npm_target=$(node -p "require('./package.json').packageManager.replace(/^npm@/, '')")
if [[ "$(npm --version 2>/dev/null)" != "$npm_target" ]]; then
  load_nvm
  nvm use "$node_target" || fail 'Abre Ubuntu, ejecuta nvm install y vuelve a intentarlo.'
  npm install --global "npm@$npm_target" ||
    fail 'No se pudo instalar npm en la versión de Node administrada por nvm. Comprueba tu conexión; no uses sudo.'
fi
[[ "$(npm --version 2>/dev/null)" == "$npm_target" ]] ||
  fail 'La versión activa de npm no coincide con package.json.'
printf 'Node.js %s y npm %s listos.\n' "$node_target" "$npm_target"

step '[3/4] Instalar las dependencias del proyecto'
npm ci || fail 'No se completó npm ci. Revisa el error anterior y repite el comando; no borres .env ni .local.'
printf 'Dependencias instaladas.\n'

step '[4/4] Preparar Actual Budget endurecido'
node --import tsx scripts/setup-hardened-actual.ts "${prepare_args[@]}" ||
  fail 'No se ha podido verificar y preparar Actual Budget. Conserva .env, .local y tus copias.'
printf '\nPreparación completada. No se han iniciado servicios ni cambiado presupuestos.\n'
if [[ "${#prepare_args[@]}" != 0 ]]; then
  printf 'Si usas nvm, ejecuta nvm use. Continúa con npm run actual:start -- --initialize-fresh.\n'
else
  printf 'Si usas nvm, ejecuta nvm use en tu terminal. Sigue con «Conectar Actual Budget» en docs/installation.md.\n'
fi
