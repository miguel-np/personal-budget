# Instalar Personal Budget en Windows

Vas a preparar Ubuntu en Windows, conectar Actual Budget y abrir tu primer **Resumen**. Los dos servicios funcionan en tu equipo: Actual guarda el presupuesto y Personal Budget te ayuda a entenderlo.

## Antes de empezar

- Necesitas Windows 11 con WSL2 (recomendamos Ubuntu), Docker con Compose y conexión a Internet para la descarga inicial.
- La preparación usa Node.js **26.15.1** y npm **12.2.3**. El asistente de terminal lee las versiones fijadas del proyecto; no necesitas buscarlas ni instalarlas por separado si ya tienes nvm.
- No necesitas conectar el banco, usar IA ni instalar Ollama, SearXNG o un cliente MCP. Puedes empezar con un presupuesto vacío.

Si ya instalaste la aplicación y solo quieres abrirla, ve a [Volver a abrir la aplicación](#volver-a-abrir-la-aplicación).

## 1. Preparar Windows y Ubuntu

**En PowerShell (Windows):**

```powershell
wsl -l -v
```

Si Ubuntu no aparece o figura con **VERSION 1**, sigue la [guía de Microsoft para WSL](https://learn.microsoft.com/windows/wsl/install) hasta que aparezca con **VERSION 2**. Después abre **Ubuntu** desde Inicio. Usa esa misma terminal para los comandos de los siguientes pasos.

**En Ubuntu:**

```bash
sudo apt update
sudo apt install -y git curl build-essential
```

Instala [nvm](https://github.com/nvm-sh/nvm#installing-and-updating) para gestionar Node.js y vuelve a abrir Ubuntu. Abre Docker Desktop en Windows y habilita la integración de Ubuntu en sus ajustes de WSL; también puedes utilizar Docker Engine con Compose instalado en Ubuntu. Consulta la [guía de Docker para WSL](https://docs.docker.com/desktop/features/wsl/).

**Puedes continuar cuando** Ubuntu figura con VERSION 2, Docker ha terminado de arrancar y `command -v nvm` muestra `nvm`. Si no aparece, vuelve a abrir Ubuntu y revisa la instalación de nvm.

## 2. Preparar Personal Budget

**En Ubuntu:**

```bash
mkdir -p ~/projects
cd ~/projects
git clone https://github.com/miguel-np/personal-budget.git
cd personal-budget
bash scripts/setup-local.sh
```

Si ya tienes una copia, entra en esa carpeta y ejecuta solo el último comando. Usa una carpeta Linux como `~/projects`, no una unidad de Windows como `/mnt/c`.

El comando comprueba Docker, prepara Node.js y npm con las versiones del proyecto, instala las dependencias y crea el archivo local `.env` si falta. No abre servicios, no toca presupuestos y no sustituye un `.env` existente. Si se detiene, lee el mensaje, corrige el paso indicado y vuelve a ejecutar `bash scripts/setup-local.sh`.

**Puedes continuar cuando** veas «Preparación completada». Si usas nvm, ejecuta `nvm use` en la misma terminal antes de seguir; el comando anterior no cambia el Node activo de tu terminal.

## 3. Conectar Actual Budget

Si ya usabas Personal Budget en ese equipo, conserva tu archivo `.env` y la carpeta `.local`. No inicies un contenedor nuevo para reparar una conexión ni para sustituir un presupuesto existente.

En una instalación nueva, utiliza el `.env` creado por el asistente de preparación. Ya contiene la referencia oficial revisada de Actual 26.10.0, fijada por el identificador de su contenido (digest). No necesitas cambiar propietarios ni configurar un usuario de contenedor.

Docker Compose necesita BuildKit y acceso al registro de npm para construir la imagen con los [parches del servidor](safe-updates.md#parches-locales-del-servidor).

Después, ejecuta:

```bash
mkdir -m 700 -p .local/actual-server-data
docker compose up -d actual
```

Abre **http://localhost:5006** en el navegador de Windows. Si todavía no responde, espera a que arranque y comprueba el estado con `docker compose ps`. Completa la configuración de Actual y crea un presupuesto. En sus ajustes avanzados, copia el **Sync ID** (el identificador que permite a Personal Budget encontrarlo).

Abre `.env` en un editor desde Ubuntu, por ejemplo con `nano .env`. Pon el Sync ID en `ACTUAL_BUDGET_ID`. Si el servidor pide contraseña, pon **la de Actual**, no la de tu banco, en `ACTUAL_SERVER_PASSWORD`. Conserva `ACTUAL_SERVER_URL=http://127.0.0.1:5006` y `APP_HOST=127.0.0.1` para la instalación local. No compartas el archivo.

**Puedes continuar cuando** Actual abre en el navegador y guardaste esos ajustes.

## 4. Comprobar la versión de Actual

Personal Budget usa el SDK de Actual **26.12.0**. En una instalación nueva, el `.env` preparado inicia Actual **26.10.0** con la referencia oficial fijada. Antes de abrir Personal Budget, alinea el servidor con el SDK siguiendo [Actualizaciones seguras](safe-updates.md). El actualizador verifica la transición y escribe la referencia con el digest aprobado.

```bash
docker compose ps
```

Busca la versión en la columna **IMAGE**:

| Versión de Actual | Qué hacer |
|---|---|
| 26.10.0 | Completa el paso a 26.11.0 y después el paso a 26.12.0. |
| 26.11.0 | Completa solo el paso a 26.12.0. |
| 26.12.0 | Pasa directamente a «Abrir tu primer Resumen». |
| Otra versión, o no aparece | Detente y consulta la [guía de actualización](safe-updates.md) antes de cambiar nada. |

### Solo si tienes 26.10.0: pasar a 26.11.0

Primero comprueba que la transición se puede hacer. Solo si la comprobación sale bien, ejecuta la segunda orden. Esta última crea una copia cifrada antes de cambiar la versión.

```bash
npm run update:actual -- preflight --to actualbudget/actual-server:26.11.0
```

```bash
npm run update:actual -- update --to actualbudget/actual-server:26.11.0 --confirm
```

### Si tienes 26.11.0: pasar a 26.12.0

Repite la misma comprobación. Solo si sale bien, continúa con la actualización.

```bash
npm run update:actual -- preflight --to actualbudget/actual-server:26.12.0
```

```bash
npm run update:actual -- update --to actualbudget/actual-server:26.12.0 --confirm
```

**Puedes continuar cuando** `docker compose ps` muestra **26.12.0** y Actual vuelve a abrir en el navegador. Si una orden falla, no avances ni borres datos: sigue las [instrucciones de recuperación](safe-updates.md#recuperación-explícita-tras-una-actualización-fallida).

## 5. Abrir tu primer Resumen

```bash
npm run doctor
```

Comprueba que no hay errores, que **Servidor Actual** responde y que no falta el identificador de presupuesto. Los avisos de API o frontend apagados son normales antes de arrancar Personal Budget.

```bash
npm run start:local
```

Cuando la terminal indique **personal-budget listo**, abre **http://127.0.0.1:4173** desde el navegador de Windows. Mantén abierta la terminal. Pulsa **Ver mi resumen** para empezar con las preferencias actuales. Si quieres elegir las cuentas, la divisa o el periodo, pulsa **Personalizar análisis**. Si estás usando un presupuesto recién creado, verás un estado vacío hasta que registres movimientos; no necesitas importar un extracto para comprobar la conexión.

**Has terminado cuando** puedes abrir **Resumen**, ver el periodo y la divisa en uso y encontrar tus cuentas en **Cuentas** si ya las has creado. Sigue con la [guía de uso](usage.md) para añadir o importar movimientos y revisar presupuestos.

## Volver a abrir la aplicación

Desde tu carpeta del proyecto en Ubuntu:

```bash
nvm use
docker compose up -d actual
npm run start:local
```

Omite `nvm use` si no usas nvm y ya tienes las versiones fijadas activas. No vuelvas a instalar las dependencias en cada arranque. Para cerrar Personal Budget, pulsa `Ctrl+C` en la terminal. Actual puede seguir funcionando.

## Antes de utilizar datos reales

Lee [Backup y restauración](backup-restore.md) y guarda una copia cifrada y su clave en lugares separados. No publiques ni compartas `.env`, claves, archivos bancarios, la carpeta `.local`, copias de seguridad ni logs sin sanear. Para pedir ayuda, comparte el paso, tu versión y el mensaje de error sin datos privados.

La IA, la [búsqueda web](web-search.md) y [MCP](mcp.md) son opcionales. Consulta sus propios pasos solo si necesitas esas funciones.

## Si te quedas atascado

| Qué ves | Cómo continuar |
|---|---|
| `nvm: command not found` | Instala nvm o vuelve a abrir Ubuntu después de instalarlo. |
| Docker no responde | Abre Docker Desktop, activa la integración de Ubuntu y ejecuta de nuevo el paso. |
| Actual no abre en el puerto 5006 | Revisa `docker compose ps` y `docker compose logs --tail=100 actual`. No borres `.local`. |
| No aparece el presupuesto | Revisa el Sync ID, la contraseña de Actual si la usas y el diagnóstico de `npm run doctor`. |
| El puerto está ocupado | Identifica el proceso antes de cerrar nada. Consulta [Resolución de problemas](troubleshooting.md). |
