# Instalar Personal Budget en Windows

**La nueva ruta de instalación está pendiente de la imagen endurecida de Actual 26.12.0 validada y publicada por digest.** Mientras tanto, no inicies una instalación nueva, migración ni recuperación con imágenes anteriores. Conserva los presupuestos, la configuración, los volúmenes y las copias existentes. Consulta el [estado de la nueva imagen](hardened-actual.md#límite-del-candidato).

Personal Budget y Actual funcionan en tu equipo: Actual guarda el presupuesto y Personal Budget te ayuda a entenderlo.

## Antes de empezar

- Necesitas Windows 11 con WSL2 (recomendamos Ubuntu), Docker con Compose y conexión a Internet para la descarga inicial.
- La preparación usa Node.js **26.15.1** y npm **12.2.3**, fijados en el proyecto.
- No necesitas conectar el banco, usar IA ni instalar Ollama, SearXNG o un cliente MCP.

Si ya instalaste la aplicación y Actual sigue en ejecución, ve a [Volver a abrir la aplicación](#volver-a-abrir-la-aplicación).

## 1. Preparar Windows y Ubuntu

**En PowerShell (Windows):**

```powershell
wsl -l -v
```

Si Ubuntu no aparece o figura con **VERSION 1**, sigue la [guía de Microsoft para WSL](https://learn.microsoft.com/windows/wsl/install) hasta que aparezca con **VERSION 2**. Después abre Ubuntu desde Inicio.

**En Ubuntu:**

```bash
sudo apt update
sudo apt install -y git curl build-essential
```

Instala [nvm](https://github.com/nvm-sh/nvm#installing-and-updating) para gestionar Node.js y vuelve a abrir Ubuntu. Prepara la integración de Docker Desktop siguiendo la [guía de Docker para WSL](https://docs.docker.com/desktop/features/wsl/). Preparar estas herramientas no requiere iniciar un servidor Actual.

## 2. Preparar Personal Budget

Puedes obtener el código en una carpeta Linux como `~/projects`, no en una unidad de Windows como `/mnt/c`.

```bash
mkdir -p ~/projects
cd ~/projects
git clone https://github.com/miguel-np/personal-budget.git
cd personal-budget
```

Si ya tienes una copia, conserva su archivo `.env` y la carpeta `.local`. No regeneres la configuración: el asistente de preparación todavía conserva la referencia anterior y no es la nueva ruta aprobada. El resto de los pasos de instalación se publicarán con la imagen validada.

## 3. Conectar Actual Budget

Si ya tienes Actual en ejecución, Personal Budget utiliza su **Sync ID** y, si corresponde, la contraseña de Actual para localizar el presupuesto. Conserva `ACTUAL_BUDGET_ID`, `ACTUAL_SERVER_PASSWORD`, `ACTUAL_SERVER_URL=http://127.0.0.1:5006` y `APP_HOST=127.0.0.1` en la configuración existente. No compartas el archivo `.env`.

Si Actual no está en ejecución o no tienes una instalación previa, espera a la nueva ruta aprobada. No crees un contenedor ni montes un volumen anterior sobre la imagen de laboratorio.

## 4. Comprobar la versión de Actual

Personal Budget usa el SDK de Actual **26.12.0**. La referencia anterior de Compose y de la plantilla local (26.10.0) permanece temporalmente sin cambios para no alterar instalaciones existentes durante esta transición. No es el destino de una nueva instalación, migración o recuperación.

La versión endurecida requiere un digest publicado y verificado, además de la compatibilidad acreditada con los datos que se vayan a utilizar. No se deduce esa compatibilidad a partir del número de versión.

### Solo si tienes 26.10.0: pasar a 26.11.0

Referencia histórica de la ruta anterior. No ejecutes esa transición; conserva tus datos, configuración y copias. Consulta el [estado de la actualización](safe-updates.md).

### Si tienes 26.11.0: pasar a 26.12.0

Referencia histórica de la ruta anterior. No inicies esa actualización ni uses la imagen oficial como alternativa de recuperación. La nueva ruta se documentará cuando esté aprobada.

## 5. Abrir tu primer Resumen

Si tu instancia instalada de Actual sigue disponible en `http://127.0.0.1:5006` y Personal Budget ya está preparado, puedes comprobar la conexión:

```bash
npm run doctor
npm run start:local
```

Si Actual no responde, detente sin iniciar otro contenedor ni cambiar los datos. Cuando Personal Budget esté listo, abre **http://127.0.0.1:4173** desde el navegador de Windows. Pulsa **Ver mi resumen** para empezar con las preferencias actuales o **Personalizar análisis** para elegir cuentas, divisa y periodo.

Consulta la [guía de uso](usage.md) para añadir o importar movimientos y revisar presupuestos.

## Volver a abrir la aplicación

Solo si tu instancia existente de Actual continúa en ejecución, desde tu carpeta del proyecto en Ubuntu:

```bash
nvm use
npm run start:local
```

Omite `nvm use` si ya tienes las versiones fijadas activas. No recrees ni reinicies una imagen anterior como reparación. Para cerrar Personal Budget, pulsa `Ctrl+C` en la terminal.

## Antes de utilizar datos reales

Conserva las copias cifradas y sus claves en lugares separados. No publiques ni compartas `.env`, claves, archivos bancarios, la carpeta `.local`, copias de seguridad ni logs sin sanear. La recuperación de la imagen endurecida se habilitará mediante una ruta aprobada, no mediante la reactivación de una imagen anterior.

La IA, la [búsqueda web](web-search.md) y [MCP](mcp.md) siguen siendo opcionales.

## Si te quedas atascado

| Qué ves | Cómo continuar |
|---|---|
| `nvm: command not found` | Instala nvm o vuelve a abrir Ubuntu después de instalarlo. |
| Docker no responde | Comprueba su integración con Ubuntu; no inicies un servidor alternativo. |
| Actual no abre en el puerto 5006 | Conserva los datos y la configuración sin recrear el contenedor. |
| No aparece el presupuesto al usar una instancia existente | Revisa el Sync ID y la contraseña de Actual si la usas, sin compartirlos. |
| El puerto está ocupado | Identifica el proceso antes de cerrar nada. Consulta [Resolución de problemas](troubleshooting.md). |
