# Personal Budget

**Personal Budget** es una aplicación web local para entender, organizar y planificar tus finanzas personales. Utiliza [Actual Budget](https://actualbudget.org/) como fuente de verdad para cuentas, movimientos y presupuestos, y añade informes, planificación, inteligencia financiera y patrimonio.

No necesitas saber programar para utilizarla. Sí necesitas seguir la instalación inicial y mantener una copia de seguridad. La aplicación está pensada para ejecutarse en tu propio equipo, no como un servicio web público.

## Visión de producto

Personal Budget evoluciona hacia un acompañante financiero que explica qué ocurre con tu dinero, qué merece atención y qué puedes revisar a continuación. La experiencia debe dejar claro qué datos utiliza, qué falta y qué parte de un resultado es observada, estimada o proyectada. Actual Budget sigue siendo la fuente de verdad y las funciones esenciales no dependen de IA.

La [especificación de experiencia de producto](docs/product-experience.md) describe esta dirección y distingue las capacidades actuales de las propuestas que todavía requieren desarrollo.

## Empieza aquí

Si es la primera vez que instalas el proyecto, sigue estos pasos en orden:

1. Lee [qué necesitas antes de instalar](docs/installation.md#antes-de-empezar).
2. Sigue la [instalación guiada para Windows + WSL2](docs/installation.md): prepara el entorno con un comando y continúa hasta abrir tu primer Resumen.
3. Consulta la [guía de uso](docs/usage.md) para aprender a utilizar la aplicación.
4. Abre el [catálogo de funcionalidades](docs/features.md) si quieres saber qué hace cada sección.
5. Si algo falla, consulta [resolución de problemas](docs/troubleshooting.md).

**Tiempo de instalación:** depende de si ya tienes WSL2, Docker y Node.js instalados. La primera descarga de dependencias e imágenes puede tardar varios minutos.

## Qué puedes hacer

- Consultar ingresos, gastos, ahorro y evolución de tus finanzas.
- Gestionar y revisar movimientos, cuentas, categorías y presupuestos.
- Importar movimientos CSV y OFX con previsualización y confirmación.
- Comparar periodos y exportar informes a PDF imprimible, Excel, CSV y JSON.
- Planificar pagos recurrentes candidatos, objetivos de ahorro y compromisos futuros.
- Revisar alertas, anomalías, tendencias y propuestas presupuestarias.
- Registrar patrimonio externo y justificantes.
- Consultar un asistente multiproveedor opcional. Elige entre los proveedores y modelos configurados y disponibles para la consulta; no hay una selección predeterminada.
- [Investigar fuentes públicas](docs/web-search.md) con consentimiento por consulta. Puedes preparar un borrador con el modelo que elijas y revisarlo antes de buscar. Ollama sintetiza las fuentes en local.
- Conectar clientes compatibles mediante MCP local de solo lectura (12 herramientas y 5 prompts; ver [MCP](docs/mcp.md) y [Workflows y Skills de IA](docs/ai-workflows.md)).

Consulta el [catálogo completo](docs/features.md), con el alcance y las limitaciones de cada función.

## Requisitos

El entorno objetivo documentado es Windows + WSL2 (Ubuntu recomendado), Docker/Compose, Git y:

| Herramienta | Versión fijada |
|---|---:|
| Node.js | 26.15.1 |
| npm | 12.2.3 |
| Actual Budget server / API | 26.12.0 como versión objetivo; una instalación nueva parte de la imagen oficial 26.10.0 fijada por digest |

Las versiones exactas y sus razones están en la [baseline de versiones](docs/version-baseline.md). No actualices Actual cambiando directamente el tag de Docker: utiliza el procedimiento de [actualización segura](docs/safe-updates.md).

## Uso diario

Después de completar la instalación inicial, desde WSL y la carpeta del repositorio:

```bash
docker compose up -d actual
npm run doctor
npm run start:local
```

Abre **http://127.0.0.1:4173** en el navegador. El comando inicia la API y sirve el frontend compilado. Para detener Personal Budget, pulsa `Ctrl+C` en esa terminal. Actual puede permanecer en ejecución.

La primera instalación y la configuración del presupuesto se explican en [Instalación](docs/installation.md). No vuelvas a ejecutar `npm ci` en cada arranque: solo es necesario al instalar o cambiar dependencias.

## Qué datos salen del equipo

La aplicación está diseñada para uso local:

- Actual Budget mantiene las cuentas, categorías, movimientos y presupuestos.
- La API y la interfaz se enlazan a loopback; no están pensadas para exponerse a Internet o a la red local.
- Por defecto los datos financieros permanecen en local. Ollama puede explicar los resultados sin sacarlos del equipo.
- El chat general externo admite contenido público o sintético. Para compartir tus propios datos, elige proveedor y modelo y abre **Compartir mis datos**. Revisa el contenido final y autoriza cada envío. Consulta [privacidad](docs/privacy.md) y [configuración de proveedores](docs/local-ai.md).
- La búsqueda web es otro permiso: permanece desactivada por defecto y solo envía la consulta que confirmes. SearXNG y los motores upstream pueden recibir esa consulta.
- En **Informes**, consultar índices públicos del INE o el archivo histórico del IPCA de Eurostat requiere autorizar cada consulta. Solo se piden series públicas; las cuentas, los movimientos, los importes, las categorías y el mes elegido para la comparación no salen del equipo. El archivo de Eurostat cubre 2023–2025 y no muestra inflación actual. Consulta el [alcance de las fuentes estadísticas](docs/economic-data-gateway.md).
- MCP se ejecuta por stdio y sus herramientas financieras son de consulta o simulación no persistente.

Lee [Privacidad](docs/privacy.md), [Seguridad](SECURITY.md) y [Búsqueda web](docs/web-search.md) antes de activar integraciones externas. No introduzcas credenciales bancarias ni compartas extractos, backups o archivos `.env` para pedir ayuda.

En **Configuración** puedes cambiar el presupuesto local, editar la interfaz y la divisa o consultar el estado de los servicios. Las preferencias de interfaz y divisa se aplican al guardar. Restablecerlas no modifica Actual; para recuperar datos utiliza la [guía de copias de seguridad](docs/backup-restore.md).

## Documentación por perfil

| Si eres… | Empieza por |
|---|---|
| Usuario nuevo | [Instalación](docs/installation.md) → [Guía de uso](docs/usage.md) |
| Quieres conocer todas las funciones | [Catálogo de funcionalidades](docs/features.md) |
| Necesitas configurar servicios | [Configuración](docs/configuration.md) |
| Quieres solucionar un error | [Resolución de problemas](docs/troubleshooting.md) |
| Desarrollador junior | [Guía de desarrollo](docs/development.md) |
| Colaborador | [CONTRIBUTING](CONTRIBUTING.md) |
| Necesitas detalles técnicos | [Índice de documentación](docs/index.md) |

## Arquitectura, calidad y estado

**Actual Budget** es la fuente de verdad financiera. El monorepo separa responsabilidades en siete workspaces:

| Workspace | Responsabilidad |
|---|---|
| `packages/app-config` | Validación de configuración compartida entre la API y la web. |
| `packages/finance-core` | Contratos de dominio y cálculos financieros deterministas, sin depender de proveedores ni transporte. |
| `packages/statement-import` | Lectura y normalización de extractos CSV y OFX compartida entre web y API. |
| `services/actual-adapter` | Encapsula el SDK oficial de Actual y adapta sus datos y errores. |
| `services/api` | API local Fastify; coordina dominio, adaptadores y persistencia propia. |
| `apps/web` | Interfaz React/Vite; consume la API local. |
| `services/mcp` | Servidor MCP opcional por stdio, con herramientas de consulta/simulación y permisos explícitos. |

Los datos propios de Personal Budget se guardan en almacenes locales separados y se incluyen en el backup unificado cuando están inventariados.

Consulta [Arquitectura](docs/architecture.md), [estado de implementación](docs/implementation-status.md) y [roadmap](docs/roadmap.md). El estado de issues y PR se consulta siempre en GitHub; no se deduce de un snapshot documental.

## Comandos útiles

| Comando | Para qué sirve |
|---|---|
| `npm run doctor` | Comprueba requisitos, configuración y servicios locales. |
| `npm run dev` | Inicia API y frontend en modo desarrollo desde una sola terminal. |
| `npm run start:local` | Compila e inicia la aplicación para uso diario. |
| `npm run dev:api` | Inicia la API en modo desarrollo de forma independiente. |
| `npm run dev:web` | Inicia Vite en modo desarrollo de forma independiente. |
| `npm run backup:actual` | Crea un backup cifrado unificado; requiere detener Personal Budget. |
| `npm run update:actual` | Ejecuta el procedimiento de actualización segura de Actual. |
| `npm run mcp:serve` | Inicia el servidor MCP por stdio (opcional); requiere la API local en marcha. |

Para el modo de desarrollo, inicia `npm run dev`. Si necesitas probar la integración financiera desde una instalación nueva, sigue primero los pasos 2 y 3 de la [guía de instalación](docs/installation.md). Si ya tienes Actual configurado puedes iniciarlo por separado:

```bash
docker compose up -d actual
```

Los comandos de backup, restauración y actualización tienen efectos sobre datos persistentes: consulta sus guías antes de ejecutarlos.

## Licencia

El código y la documentación originales están bajo MIT. Los datos financieros del usuario no forman parte de esta licencia; las dependencias, componentes, modelos y servicios de terceros conservan sus propias licencias.
