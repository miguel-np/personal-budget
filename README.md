# Personal Budget

<img src="apps/web/public/personal-budget.svg" alt="" width="56" height="56" />

**Personal Budget** es una aplicación web local para entender, organizar y planificar tus finanzas personales. Reúne tus cuentas, movimientos, presupuestos y objetivos, con informes para revisar cómo cambia tu situación financiera.

No necesitas saber programar para utilizarla. Sí necesitas seguir la instalación inicial y mantener una copia de seguridad. La aplicación está pensada para ejecutarse en tu propio equipo, no como un servicio web público.

## Visión de producto

Personal Budget evoluciona hacia un acompañante financiero que explica qué ocurre con tu dinero, qué merece atención y qué puedes revisar a continuación. La experiencia debe dejar claro qué datos utiliza, qué falta y qué parte de un resultado es observada, estimada o proyectada. Las funciones financieras esenciales están disponibles sin IA.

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
- Importar movimientos CSV, OFX y QFX compatible con previsualización y confirmación.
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

Consulta la [guía de instalación](docs/installation.md) y el [procedimiento de actualización segura](docs/safe-updates.md) para preparar y mantener el entorno local. Las versiones de los componentes se detallan en la [baseline de versiones](docs/version-baseline.md).

## Uso diario

En Windows puedes hacer doble clic en `Personal-Budget.cmd` dentro de la carpeta de WSL y elegir **Abrir Personal Budget**. También puedes iniciar desde WSL en la carpeta del proyecto ya preparado.

```bash
npm run actual:start
npm run doctor
npm run start:local
```

La [imagen endurecida de Actual 26.12.0](docs/hardened-actual.md) se fija por digest y se comprueba antes del arranque. Las instalaciones anteriores y sus copias no se migran automáticamente; consérvalas.

Abre **http://127.0.0.1:4173** en el navegador. El último comando inicia la aplicación. Para detener Personal Budget, pulsa `Ctrl+C` en esa terminal.

La primera instalación y la configuración del presupuesto se explican en [Instalación](docs/installation.md). No vuelvas a ejecutar `npm ci` en cada arranque: solo es necesario al instalar o cambiar dependencias.

## Qué datos salen del equipo

La aplicación está diseñada para uso local:

- La API y la interfaz se enlazan a loopback; no están pensadas para exponerse a Internet o a la red local.
- Por defecto los datos financieros permanecen en local. Ollama puede explicar los resultados sin sacarlos del equipo.
- El chat general externo admite contenido público o sintético. Para compartir tus propios datos, elige proveedor y modelo y abre **Compartir mis datos**. Revisa el contenido final y autoriza cada envío. Consulta [privacidad](docs/privacy.md) y [configuración de proveedores](docs/local-ai.md).
- La búsqueda web es otro permiso: permanece desactivada por defecto y solo envía la consulta que confirmes. SearXNG y los motores upstream pueden recibir esa consulta.
- En **Informes**, consultar índices públicos del INE o el archivo histórico del IPCA de Eurostat requiere autorizar cada consulta. Solo se piden series públicas; las cuentas, los movimientos, los importes, las categorías y el mes elegido para la comparación no salen del equipo. El archivo de Eurostat cubre 2023–2025 y no muestra inflación actual. Consulta el [alcance de las fuentes estadísticas](docs/economic-data-gateway.md).
- MCP se ejecuta por stdio y sus herramientas financieras son de consulta o simulación no persistente.

Lee [Privacidad](docs/privacy.md), [Seguridad](SECURITY.md) y [Búsqueda web](docs/web-search.md) antes de activar integraciones externas. No introduzcas credenciales bancarias ni compartas extractos, backups o archivos `.env` para pedir ayuda.

En **Configuración** puedes cambiar el presupuesto local, editar la interfaz y la divisa o consultar el estado de los servicios. Las preferencias de interfaz y divisa se aplican al guardar. En **Copias de seguridad y restauración** puedes consultar las copias locales y, cuando la instalación permite la creación supervisada, crear una copia cifrada sin salir de la aplicación. Para recuperar datos, sigue la [guía de copias de seguridad](docs/backup-restore.md).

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

La aplicación separa la interfaz, el servicio local y los cálculos financieros. Las preferencias, la planificación y los documentos se guardan localmente y los almacenes inventariados se incluyen en la copia de seguridad.

Consulta [Arquitectura](docs/architecture.md), [estado de implementación](docs/implementation-status.md) y [roadmap](docs/roadmap.md). El estado de issues y PR se consulta siempre en GitHub; no se deduce de un snapshot documental.

## Comandos útiles

| Comando | Para qué sirve |
|---|---|
| `npm run actual:start` | Inicia exclusivamente Actual Budget endurecido aprobado. |
| `npm run actual:stop` | Detiene la imagen endurecida aprobada una vez cerrada la API. |
| `npm run doctor` | Comprueba requisitos, configuración y servicios locales. |
| `npm run dev` | Inicia API y frontend en modo desarrollo desde una sola terminal. |
| `npm run start:local` | Compila e inicia la aplicación para uso diario. |
| `npm run dev:api` | Inicia la API en modo desarrollo de forma independiente. |
| `npm run dev:web` | Inicia Vite en modo desarrollo de forma independiente. |
| `npm run mcp:serve` | Inicia el servidor MCP por stdio (opcional); requiere la API local en marcha. |

Los procedimientos con datos persistentes se detallan en las guías de [copias de seguridad](docs/backup-restore.md) y [actualización segura](docs/safe-updates.md).

## Licencia

El código y la documentación originales están bajo MIT. Los datos financieros del usuario no forman parte de esta licencia; las dependencias, componentes, modelos y servicios de terceros conservan sus propias licencias.
