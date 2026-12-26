# Operación local

Este documento describe cómo iniciar, detener y comprobar los servicios una vez completada la instalación.

## Servicios

| Servicio | Puerto | Cuándo se necesita |
|---|---:|---|
| Actual Budget | 5006 | Siempre que la API tenga que consultar el presupuesto. |
| API Fastify | 3000 | Para todas las funciones de Personal Budget. |
| Web de desarrollo (Vite) | 5173 | Durante desarrollo con `npm run dev` o `npm run dev:web`. |
| Web compilada (runtime diario) | 4173 | Para uso cotidiano con `npm run start:local`. |
| Ollama | 11434 | Solo si se activa IA local. |
| MCP | stdio, sin puerto TCP | Solo cuando un cliente MCP compatible lo inicia. |
| SearXNG | 8080 por defecto en configuración local | Solo si se activa investigación web y se configura el proveedor. |

Los servicios de Personal Budget y Actual deben permanecer ligados a loopback. No publiques sus puertos en LAN o Internet.

## Capacidad global de la API

La API admite hasta `API_MAX_INFLIGHT_REQUESTS` solicitudes normales simultáneas por proceso. El valor predeterminado es `96` y el rango permitido es `1`–`128`. Puedes ajustarlo en `.env`; el servidor rechaza la configuración fuera de ese rango al arrancar. No hay cola: cuando se alcanza la capacidad, las rutas normales responden `503 API_OVERLOADED` con `Retry-After: 1`; vuelve a intentarlo después de ese intervalo. `/health` y `/ready` permanecen disponibles durante la saturación, siempre después de validar Host/Origin/Referer/Fetch Metadata.

La capacidad es compartida por todas las rutas y todos los clientes del proceso. No distingue procesos, usuarios ni direcciones IP y no sustituye autenticación ni rate limiting por cliente. No protege frente a malware ni procesos con los mismos permisos locales. Los límites independientes se mantienen: cuerpo de 1 MiB, plazo de 30 segundos para recibir la petición completa, timeout de inactividad del socket de 30 segundos y límites específicos de Ollama y búsqueda web. Si el cliente cancela o vence uno de esos límites con el cuerpo incompleto, la plaza se libera; si el cuerpo ya llegó y el controlador sigue trabajando, la plaza permanece ocupada hasta que termine ese trabajo.

## Arranque diario

Desde WSL, en la raíz del repositorio:

```bash
nvm use
npm run actual:start
npm run doctor
npm run start:local
```

Abre http://127.0.0.1:4173. El runtime compila, inicia API y web y coordina el cierre. Para detenerlo, pulsa Ctrl+C en la terminal del runtime.

## Acceso opcional con Tailscale Serve

Tailscale Serve puede publicar la web compilada por HTTPS dentro de tu tailnet, manteniendo Vite y la API en loopback. Configura MagicDNS y HTTPS en Tailscale y, en `.env`, establece el origin exacto del dispositivo, por ejemplo `APP_MAGICDNS_ORIGIN=https://dispositivo.tailnet.ts.net` (sin barra final). Configura `APP_ACCESS_TOKEN` como se indica abajo y reinicia Personal Budget. En el mismo entorno de red donde escucha la web, comprueba primero `tailscale serve status` y que no vas a sobrescribir una publicación existente; después configura Serve:

```bash
tailscale serve --bg 4173
tailscale serve status
```

Accede mediante el origin configurado. El navegador usa ese mismo origin para la web y la API; Vite reenvía `/api`, `/health` y `/ready` a la API local. No expongas directamente el puerto 3000, ni uses Tailscale Funnel. Si Tailscale y Personal Budget están en entornos de red distintos, configura el proxy de forma que alcance el loopback correcto; no sustituyas la escucha por `0.0.0.0`.

El ejemplo utiliza HTTPS en el puerto 443. Si se usa otro puerto, debe coincidir en el origin y en la opción `--https` de Serve.

Genera la credencial para `APP_ACCESS_TOKEN` con `openssl rand -hex 32`. El navegador pedirá el usuario `budget` y la credencial como contraseña. Limita la publicación con las ACL de la tailnet y conserva la credencial con los mismos permisos que las claves de Actual. Para revocar el acceso, cambia la credencial y reinicia web y API. Retira la publicación Serve cuando dejes de usarla.

## Autenticación en un equipo compartido

Configura `APP_ACCESS_TOKEN` también cuando otros usuarios del equipo puedan alcanzar los puertos de loopback. Restringe `.env`, los datos y las copias a la cuenta que ejecuta Personal Budget. Comparte la credencial únicamente con quien pueda leer y editar todo el presupuesto. La aplicación usa una credencial única por instalación.

En HTTP, usa la credencial solo en loopback. Para automatizaciones y el cliente de MCP local, configura la misma variable en el entorno privado del proceso y envía la cabecera `Authorization: Bearer …` en solicitudes a la API. El servidor MCP añade la cabecera a sus llamadas locales automáticamente si recibe esa variable. `/health` sigue accesible sin credenciales para supervisar el proceso. `/ready` requiere credenciales cuando la protección está activa.

## Desarrollo

Desde la raíz del repositorio, inicia API y frontend en una sola terminal:

```bash
npm run dev
```

La web de Vite está en http://127.0.0.1:5173 y la API en http://127.0.0.1:3000. El supervisor inicia `dev:api` y `dev:web` en paralelo, muestra sus registros en la misma terminal y detiene el otro servicio si uno termina. Pulsa `Ctrl+C` para cerrar ambos.

Actual Budget no se inicia automáticamente. La API de desarrollo requiere una instancia endurecida aprobada en ejecución y mantiene una operación exclusiva durante las recargas. Usa un presupuesto de desarrollo independiente e inicia el contenedor por separado:

```bash
npm run actual:start
```

No utilices los comandos de desarrollo ni ejecutes componentes directamente mientras realizas una copia o restauración. El arranque diario aprobado comprueba la imagen, los datos y la operación exclusiva antes de iniciar la API.

También puedes iniciar cada parte por separado con `npm run dev:api` y `npm run dev:web`, cada una en su propia terminal. No ejecutes estas variantes junto con `npm run dev` ni con el runtime diario `npm run start:local`: comparten los puertos de la API.

## Diagnóstico y readiness

- `npm run doctor` comprueba versiones, configuración y disponibilidad de servicios sin imprimir secretos.
- `GET /health` comprueba que la API responde.
- `GET /ready` informa de si la API está lista y de si hay un presupuesto configurado.
- `not_configured` no significa que el proceso esté apagado.
- La ausencia de Ollama no debe impedir las funciones financieras deterministas.

## Parada y persistencia

Para crear una copia desde Configuración, utiliza la operación supervisada si está disponible; no detengas los servicios manualmente durante la copia. Para una copia mediante comando local o una restauración, detén Personal Budget con Ctrl+C antes de iniciar el procedimiento. No mates procesos hijos de forma aislada y no borres los directorios persistentes para solucionar errores.

Actual puede seguir funcionando después de detener Personal Budget. Cierra la API antes de detener exclusivamente el contenedor endurecido aprobado:

```bash
npm run actual:stop
```

Para volver a iniciarlo:

```bash
npm run actual:start
```

No utilices `docker compose down -v` como solución rutinaria: puede eliminar volúmenes administrados por Docker. El directorio persistente del proyecto está en `.local/hardened/actual-server-data`.

## Backup y restauración

El backup unificado cubre el volumen de Actual, los diez almacenes JSON propios inventariados por presupuesto y documentos binarios incluidos en el manifiesto. En la creación supervisada desde Configuración, la aplicación comprueba el acceso exclusivo, detiene temporalmente los servicios locales y verifica su recuperación; no repitas una solicitud de resultado incierto. La creación por comando y la restauración requieren detener previamente la API. Lee [Backup y restauración](backup-restore.md), conserva la clave separada de las copias y verifica la recuperación en un entorno aislado.

## Actualizaciones

No hay una transición de versión de Actual aprobada actualmente. Consulta [Actualizaciones seguras](safe-updates.md). No cambies el tag de Compose ni descargues una imagen nueva manualmente para saltarte el backup, el preflight o las comprobaciones de recuperación.

Actualiza un componente cada vez. Comprueba la compatibilidad de la versión del servidor y `@actual-app/api`, revisa el backup y confirma la recuperación en un entorno aislado antes de depender del nuevo runtime.

## Límites de aceptación

La aceptación manual de Windows + WSL2 se registró para el entorno de referencia el 1 de noviembre de 2026. Cada instalación nueva debe comprobar su conexión y revisar que los datos se muestran correctamente antes de depender de ella.
