#!/usr/bin/env bash
# Prepares a local WSL checkout without starting services or touching budget data.
set -e
fail() { printf '\nNo se pudo continuar: %s\n' "$1" >&2; exit 1; }
step() { printf '\n%s\n' "$1"; }

cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
case "$PWD" in
  /mnt/[a-z]|/mnt/[a-z]/*)
    fail 'Guarda el proyecto en tu carpeta Linux de Ubuntu (por ejemplo, ~/projects), no en una unidad de Windows.' ;;
esac
[[ -f .nvmrc && -f package.json && -f package-lock.json && -f .env.example ]] ||
  fail 'Abre esta guía desde una copia completa del repositorio.'
node_target=$(<.nvmrc)

step '[1/4] Comprobar Docker en Ubuntu'
command -v docker >/dev/null || fail 'Inicia Docker Desktop y activa la integración con tu distribución WSL2.'
timeout 15s docker compose version >/dev/null 2>&1 ||
  fail 'Docker Compose no está disponible. Habilita la integración WSL2 de Docker Desktop o instala el complemento Compose de Docker Engine.'
if [[ -n "${DOCKER_CONTEXT:-}" || -z "${DOCKER_HOST:-}" ]]; then
  docker_endpoint=$(timeout 15s docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null) ||
    fail 'No se pudo comprobar el contexto de Docker. Selecciona tu contexto local.'
else
  docker_endpoint=$DOCKER_HOST
fi
[[ "$docker_endpoint" == unix:///* ]] ||
  fail 'Docker apunta a un destino no local. Usa el motor local de Ubuntu antes de continuar.'
timeout 15s docker info >/dev/null 2>&1 ||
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

step '[4/4] Preparar la configuración local'
if [[ -L .env || ( -e .env && ! -f .env ) ]]; then
  fail '.env no es un archivo normal. Consérvalo y revisa su ubicación antes de continuar.'
elif [[ -f .env ]]; then
  printf 'Se ha conservado tu archivo .env.\n'
else
  (umask 077; set -o noclobber; cat .env.example > .env) ||
    fail 'No se pudo crear .env sin sobrescribirlo. Comprueba los permisos y conserva cualquier archivo existente.'
  printf 'Se ha creado .env sin mostrar ningún dato privado.\n'
fi
printf '\nPreparación completada. No se han iniciado servicios ni cambiado presupuestos.\n'
printf 'Si usas nvm, ejecuta nvm use en tu terminal. Sigue con «Conectar Actual Budget» en docs/installation.md.\n'
