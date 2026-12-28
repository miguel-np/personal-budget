# Instalar Personal Budget en Windows

**La instalación utiliza Actual Budget 26.12.0 endurecido, fijado por un digest inmutable y verificado para tu plataforma.** Si ya tienes una instalación con otro digest, incluso de Actual 26.12.0 endurecido, conserva sus datos, configuración, copias y claves. No se realizará una migración automática ni se iniciará esa imagen anterior.

Personal Budget y Actual funcionan en tu equipo: Actual guarda el presupuesto y Personal Budget te ayuda a entenderlo.

## Lanzador para Windows

Una vez instalados WSL2, Docker y nvm y descargado el repositorio en la distribución predeterminada de WSL, abre la carpeta desde el Explorador de Windows y ejecuta **Personal-Budget.cmd**. Mantén abierta la ventana mientras usas la aplicación.

- **Abrir Personal Budget** arranca los servicios locales y compila la interfaz. Cuando esté lista, abre http://127.0.0.1:4173.
- **Diagnóstico** ejecuta las comprobaciones locales sin inicializar servidores.
- **Primera instalación** solo sirve para una copia completamente nueva. Pide confirmación, prepara el entorno y realiza la inicialización de los pasos 2 y 3. No la repitas ante un error. Conserva los archivos y revisa el diagnóstico.

- **Restaurar copia completa** permite [recuperar todos los presupuestos](backup-restore.md#restaurar) con la aplicación cerrada y la clave original disponible. Comprueba la fecha antes de confirmar.

En Linux o desde WSL puedes ejecutar `bash scripts/personal-budget.sh abrir`. Las opciones `diagnostico`, `instalar` y `restaurar` corresponden al mismo menú. Los pasos manuales siguen disponibles a continuación.

## Antes de empezar

- Necesitas Windows 11 con WSL2 (recomendamos Ubuntu), Docker con Compose y conexión a Internet para la descarga inicial.
- La preparación usa Node.js **26.15.1** y npm **12.2.3**, fijados en el proyecto.
- No necesitas conectar el banco, usar IA ni instalar Ollama, SearXNG o un cliente MCP.

Si ya preparaste la instalación con el digest actualmente aprobado, ve a [Volver a abrir la aplicación](#volver-a-abrir-la-aplicación). Si procede de un digest anterior, consulta [Actualización segura y recuperación](safe-updates.md) y conserva la instalación original.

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

Si ya tienes una copia de una instalación anterior, conserva su archivo `.env` y la carpeta `.local`. No regeneres la configuración ni copies los datos de un servidor anterior al nuevo directorio.

En una instalación nueva, ejecuta:

~~~bash
bash scripts/setup-local.sh --new-first-install
~~~

El asistente prepara Node.js y npm, instala las dependencias, comprueba la imagen endurecida aprobada para tu equipo y crea la configuración privada con una contraseña local aleatoria. No arranca servicios ni cambia presupuestos. Usa esta opción únicamente para una instalación completamente nueva. Si ya tienes una configuración o vas a recuperar una copia, utiliza la preparación habitual sin la opción `--new-first-install`; conserva tu `.env` original y sus credenciales.

## 3. Conectar Actual Budget

Desde la raíz del proyecto:

~~~bash
nvm use
npm run actual:start -- --initialize-fresh
~~~

Solo para una instalación completamente nueva preparada en el paso anterior. El comando inicializa una única vez el servidor local de Actual, verifica la contraseña privada y comprueba que no hay presupuestos activos. No crea un presupuesto ni una cuenta: la creación del primer presupuesto se realiza en Personal Budget, en el paso 5. No necesitas abrir Actual para configurar su contraseña.

Si una inicialización no se puede verificar, conserva `.env` y `.local`. No repitas un intento ya iniciado ni restablezcas el servidor. Para instalaciones existentes y verificadas usa `npm run actual:start`, sin la opción de primera inicialización. No compartas tu archivo `.env`.

## 4. Comprobar la versión de Actual

El servidor endurecido y el SDK corresponden a **26.12.0**. El asistente y los comandos de operación comprueban la referencia inmutable, la plataforma, el usuario y el directorio de datos antes del inicio. Si no coinciden, se detienen sin iniciar otra imagen.

<a id="solo-si-tienes-26100-pasar-a-26110"></a>
<a id="si-tienes-26110-pasar-a-26120"></a>

### Si ya tienes una instalación anterior

No existe una migración aprobada desde versiones anteriores a la variante endurecida. Conserva tus datos, configuración y copias. No arranques una imagen antigua para recuperar datos ni montes un volumen anterior en el nuevo contenedor. Consulta [Actualización segura](safe-updates.md).

## 5. Abrir tu primer Resumen

Una vez que el nuevo servidor endurecido esté disponible, comprueba la conexión:

```bash
npm run doctor
npm run start:local
```

Si Actual no responde, revisa el diagnóstico; no inicies otro contenedor ni cambies los datos. Cuando Personal Budget esté listo, abre **http://127.0.0.1:4173** desde el navegador de Windows.

- Si ya tienes un presupuesto disponible en el equipo, elígelo y pulsa **Activar presupuesto**.
- Con datos de aplicación y caché completamente nuevos, si el mismo servidor local endurecido con contraseña y usuario único ya contiene un presupuesto no cifrado, elígelo en **Usa un presupuesto existente**, pulsa **Revisar conexión** y confirma **Abrir este presupuesto**. No se crea otro ni se sustituyen datos anteriores. Los nombres repetidos no se pueden distinguir con este método. Al reiniciar, activa el presupuesto local de forma explícita. Esta conexión inicial no es una migración ni permite recuperar un volumen anterior.
- Si no hay presupuestos ni datos anteriores en el servidor local configurado con contraseña y usuario único, escribe un nombre y pulsa **Revisar creación**. Comprueba el nombre y la moneda configurada y pulsa **Crear presupuesto**. La aplicación comprueba el resultado antes de abrirlo. No se importan presupuestos o datos anteriores ni se crean cuentas en este paso.
- Si no se puede confirmar la creación o la conexión inicial, no repitas la operación: **Consultar estado** solo vuelve a consultar el estado y no recupera ni confirma una operación pendiente. Conserva los archivos y consulta [Resolución de problemas](troubleshooting.md#4-personal-budget-no-encuentra-el-presupuesto).

Una vez abierto el presupuesto, pulsa **Ver mi resumen** para empezar con las preferencias actuales o **Personalizar análisis** para elegir cuentas, divisa y periodo.

Consulta la [guía de uso](usage.md) para añadir o importar movimientos y revisar presupuestos.

## Volver a abrir la aplicación

Desde la carpeta del proyecto en Ubuntu:

~~~bash
nvm use
npm run actual:start
npm run start:local
~~~

Omite `nvm use` si ya tienes las versiones fijadas activas. No recrees ni reinicies una imagen anterior como reparación. Para cerrar Personal Budget, pulsa `Ctrl+C` en la terminal.

## Antes de utilizar datos reales

Conserva las copias cifradas y sus claves en lugares separados. No publiques ni compartas `.env`, claves, archivos bancarios, la carpeta `.local`, copias de seguridad ni logs sin sanear. La recuperación completa admite únicamente copias con procedencia de la misma imagen endurecida aprobada. Consulta [Copias y restauración](backup-restore.md).

La IA, la [búsqueda web](web-search.md) y [MCP](mcp.md) siguen siendo opcionales.

## Si te quedas atascado

| Qué ves | Cómo continuar |
|---|---|
| `nvm: command not found` | Instala nvm o vuelve a abrir Ubuntu después de instalarlo. |
| Docker no responde | Comprueba su integración con Ubuntu; no inicies un servidor alternativo. |
| Actual no abre en el puerto 5006 | Conserva los datos y la configuración sin recrear el contenedor. |
| No aparece un presupuesto disponible | Actualiza la lista en Personal Budget y comprueba la conexión local. Si la creación está pendiente, conserva los datos y no repitas la operación. |
| El puerto está ocupado | Identifica el proceso antes de cerrar nada. Consulta [Resolución de problemas](troubleshooting.md). |
