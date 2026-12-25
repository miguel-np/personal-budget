# Mantenibilidad, tamaño de módulos y modularización

## Objetivo

Mantener módulos que puedan comprenderse, probarse y revisarse de forma aislada. El tamaño es una señal para revisar responsabilidades, acoplamiento y complejidad; no es un sustituto del juicio técnico ni una métrica de calidad por sí misma.

## Presupuestos para código nuevo

Medir líneas de implementación no vacías (sin imports ni líneas en blanco) y bytes UTF-8 del fichero versionado, normalizando CRLF a LF para que Windows y Linux midan lo mismo:

| Nivel | Umbral | Acción |
|---|---|---|
| Objetivo | Hasta 600 líneas **y** 40 KiB | Módulo dentro del presupuesto ordinario. |
| Aviso | Más de 600 líneas **o** 40 KiB | Justificar cohesión y límites; considerar división antes de añadir más responsabilidades. |
| Revisión reforzada | Más de 1.000 líneas **o** 64 KiB | La PR debe explicar por qué el módulo sigue cohesionado, qué límites impiden extraerlo y qué plan de reducción existe. |

Estos umbrales guían la revisión y se aplican incrementalmente en CI: los ficheros nuevos deben respetarlos y los módulos heredados que ya los superan no pueden crecer en líneas de implementación ni bytes. No se debe dividir código de forma mecánica para cumplir una cifra, crear micro-módulos con una sola función trivial ni modificar comportamiento como efecto secundario.

Las excepciones heredadas se reducen incrementalmente. Una excepción debe tener responsable, dominio acotado, pruebas de regresión y una propuesta de siguiente extracción.

## Snapshot de módulos grandes

Medición de referencia de `main` en el commit `98bdbb270101116f1fb5fe032101e78558c63035` (15-nov-2026). Tamaños tomados del árbol Git y líneas del contenido versionado; sirven como baseline, no como presupuesto objetivo:

| Fichero | Bytes | Líneas | Observación |
|---|---:|---:|---|
| `services/api/src/app.ts` | 250.632 | 4.282 | Composición y 56 handlers/rutas; muy por encima del presupuesto. |
| `services/api/src/local-ai.ts` | 51.466 | 964 | Cliente, contexto y flujos de tool calling; coordinar con el trabajo de frontera de proveedor. |
| `services/api/src/portfolio-routes.ts` | 38.572 | 561 | Plugin Fastify de dominio separado; patrón existente de referencia. |
| `apps/web/src/App.tsx` | 70.052 | 1.071 | Shell, navegación y composición web; separar responsabilidades de shell. |
| `apps/web/src/styles.css` | 71.107 | 1.154 | Hoja global amplia; dividir por capas/áreas sin alterar cascada. |
| `apps/web/src/MovementManager.tsx` | 55.816 | 926 | Gestión de movimientos; revisar subresponsabilidades y estados. |
| `apps/web/src/MovementTools.tsx` | 52.214 | 798 | Herramientas de movimientos; revisar límites con el gestor. |

## Estrategia de modularización

### API Fastify

Existe un ejemplo de plugin de dominio en `portfolio-routes.ts`. La siguiente evolución debe mantener `buildApp` como composition root, registrar plugins en orden explícito e inyectar dependencias mediante contratos tipados.

Secuencia recomendada, en PR separadas:

1. **Mapa y contratos de rutas:** documentar rutas, schemas, hooks, almacenamiento utilizado, permisos y dependencias. Proteger el comportamiento actual con tests API/contrato.
2. **Preferencias y configuración:** separar rutas de preferencias/currency/account scope/app settings con sus schemas y almacenamiento.
3. **Movimientos e importación:** extraer lecturas/escrituras de transacciones, previsualización/confirmación de importación y transferencias, sin cambiar semántica.
4. **Presupuestos e informes:** extraer presupuesto mensual, resumen, informes e insights relacionados.
5. **Planificación e inteligencia:** extraer planificación, compromisos, alertas, flujo de caja, hallazgos y revisiones, una frontera cada vez.
6. **Asistente e investigación:** separar estado/chat, investigación web, validación de evidencias y límites de tool calling. Coordinar con cambios independientes en `local-ai.ts` y no solapar la PR #123.

Cada plugin debe recibir solo las dependencias que utiliza. No usar singletons globales ni importar `app.ts` desde módulos de rutas. Mantener schemas y tipos cerca de su dominio salvo que sean contratos realmente compartidos. Los manejadores globales de errores, cierre y configuración HTTP permanecen en composición común.

### React y CSS

- Mantener `App.tsx` como shell/composición de rutas; mover estado y lógica de dominio a hooks o módulos próximos al panel propietario.
- Evitar mover toda la lógica a un mega-contexto global. Compartir estado solo cuando exista un propietario claro y varios consumidores reales.
- Reducir `MovementManager.tsx` y `MovementTools.tsx` por flujo/responsabilidad; conservar una única fuente de validación y confirmación.
- Organizar CSS por tokens/base/layout/componentes y, después, estilos de área. Antes de separar ficheros, preservar orden de importación, especificidad, responsive, temas y movimiento reducido.
- No introducir CSS Modules, estado global ni dependencias solo por dividir ficheros.

## Protección de comportamiento

Antes de cada extracción:

- Enumerar endpoints, inputs/outputs, errores, side effects, persistencia y eventos.
- Añadir o identificar tests de contrato y regresiones por ruta/flujo.
- Confirmar que Actual sigue siendo la fuente de verdad y que no hay acceso directo a su SQLite.
- Mantener confirmación de escrituras, idempotencia, límites, sanitización de logs y aislamiento local.
- Ejecutar lint, typecheck, test:coverage, build, auditorías y E2E según impacto.
- Comparar diff y resultados; no mezclar refactors con cambios funcionales.

## Criterios de éxito

- Módulos nuevos dentro del presupuesto salvo excepción motivada.
- Plugins con dependencias explícitas y contratos tipados; sin ciclos.
- Ningún cambio de contrato público, cálculo financiero o persistencia derivado de una extracción.
- Pruebas que demuestren equivalencia de comportamiento antes/después.
- PR pequeñas por dominio, revisables y reversibles.
- Excepciones heredadas con reducción progresiva y sin refactor masivo.


## Enforcement en CI

El gate npm run quality:repo convierte en comprobaciones automáticas parte de estas reglas:

- Los workspaces no pueden importar internals de capas superiores ni dependencias reservadas a otro componente. La API puede depender de app-config, finance-core y actual-adapter; la web solo puede depender de app-config; el adaptador puede depender de finance-core; MCP permanece aislado de los paquetes de backend.
- Los paquetes internos declarados en los manifiestos deben respetar la misma dirección de dependencias.
- Los ficheros nuevos de código no pueden superar 600 líneas de implementación no vacías (sin contar imports) ni 40 KiB.
- Un fichero heredado que ya supere alguno de esos límites no puede crecer en líneas de implementación no vacías ni bytes en una contribución.
- Los enlaces locales de Markdown y los comandos npm run documentados deben apuntar a destinos existentes.

La comparación de tamaño usa el merge-base del PR (o el commit anterior en un push), solo evalúa los ficheros de código modificados y normaliza CRLF/LF antes de medir bytes. Los módulos heredados grandes siguen siendo deuda técnica: el gate evita ampliarlos, pero no afirma que estén modularizados ni que SOLID se pueda certificar automáticamente.

ESLint se ejecuta sin tolerancia a warnings y TypeScript mantiene strict, noUnusedLocals y noUnusedParameters. Para los ficheros de código modificados, el gate incremental compara los diagnósticos de las reglas nativas de ESLint `complexity` (máximo 20) y `max-depth` (máximo 4) entre el merge-base y el cambio. Bloquea toda infracción nueva o todo aumento de una infracción heredada, pero no atribuye al cambio deuda previa que permanece igual o disminuye. Los ficheros nuevos se comparan con una línea base vacía. No se usa un analizador AST propio. La duplicación y la cohesión siguen requiriendo revisión técnica: una métrica automática no sustituye el análisis de responsabilidades ni los contratos entre módulos.

## Seguimiento de modularización — 30 de noviembre de 2026

La extracción de la issue [#173](https://github.com/miguel-np/personal-budget/issues/173) mueve la agenda, los objetivos, los compromisos y el restablecimiento local a `services/api/src/planning-routes.ts`, registrado desde `app.ts` mediante dependencias explícitas.

Medición sobre el contenido versionado de esta intervención, partiendo de `main` en `e7c731ccbfcd99a876fef7eaa2342a5d5b3ee647`:

| Fichero | Antes | Después |
|---|---:|---:|
| `services/api/src/app.ts` | 1.858 líneas · 100.595 bytes | 1.517 líneas · 79.061 bytes |
| `services/api/src/planning-routes.ts` | No existía | 438 líneas · 24.787 bytes |

El plugin queda dentro del presupuesto de 600 líneas y 40 KiB. `app.ts` sigue por encima de ese presupuesto: conserva la composición Fastify, hooks y rutas de otros dominios, por lo que esta extracción es progreso incremental y no la finalización de la modularización global. La equivalencia de comportamiento se valida con las pruebas API existentes de planificación y debe confirmarse en CI sobre el SHA definitivo de la PR.

## Extracción de mejoras presupuestarias — issue #175

La PR asociada traslada las seis rutas de `/api/v1/budget-improvements` a `services/api/src/budget-improvement-routes.ts`. El composition root conserva el servicio de ensamblado de contexto y lo inyecta como callback tipado; el plugin posee sus schemas HTTP y coordina las operaciones de persistencia ya existentes.

Medición sobre la rama de trabajo a partir de `main` en `4abf51104dda815a2e737be7b1e04ed8423425b0`:

| Fichero | Antes | Después |
|---|---:|---:|
| `services/api/src/app.ts` | 1.516 líneas · 79.080 bytes | 1303 líneas · 67.145 bytes |
| `services/api/src/budget-improvement-routes.ts` | No existía | 255 líneas · 13.416 bytes |

La extracción es estructural: mantiene los cuerpos de las seis rutas y la lógica financiera existentes. `app.ts` continúa por encima del presupuesto general y debe seguir reduciéndose por dominios independientes.

## Extracción de inteligencia y revisiones periódicas — issue #177

La extracción traslada seis rutas HTTP y sus schemas a `services/api/src/intelligence-routes.ts`. El cálculo determinista sigue en `intelligence-service.ts`; la generación de informes periódicos, en `periodic-review-service.ts`; y los almacenes locales no cambian. El composition root inyecta el generador y un cliente de IA limitado a `explain`.

Medición sobre la rama de trabajo a partir de `main` en `003af48780668f0cb4cfe186a65db0fe28169362`:

| Fichero | Antes | Después |
|---|---:|---:|
| `services/api/src/app.ts` | 1303 líneas · 67.145 bytes | 1069 líneas · 53.924 bytes |
| `services/api/src/intelligence-routes.ts` | No existía | 313 líneas · 15.954 bytes |

Los seis cuerpos de ruta se trasladan sin cambios. La explicación local mantiene cancelación por desconexión, listeners, contexto agregado y códigos de error. `app.ts` permanece por encima del presupuesto de módulo y requiere más extracciones independientes.

## Extracción de presupuestos, informes e insights — issue #179

La extracción traslada cinco endpoints a `services/api/src/budget-insights-routes.ts`. El helper compartido `openAccountTransactions` permanece en `app.ts` y se inyecta al plugin porque también lo consumen los flujos de categorización y previsión. El acceso de IA de las sugerencias se estrecha al método `classifyCategories`; las reglas y límites del servicio no cambian.

Medición sobre la rama de trabajo a partir de `main` en `4e4c3ca2f232d806b6928a351c50a89fb4ae82cf`:

| Fichero | Antes | Después |
|---|---:|---:|
| `services/api/src/app.ts` | 1.069 líneas · 53.924 bytes | 913 líneas · 44.678 bytes |
| `services/api/src/budget-insights-routes.ts` | No existía | 240 líneas · 12.392 bytes |

Los cuerpos de las cinco rutas y sus schemas se trasladan literalmente. `app.ts` continúa por encima del presupuesto global y seguirá reduciéndose por dominios independientes.

## Extracción del libro mayor — issue #181

La extracción traslada las rutas de cuentas, categorías, consulta y edición individual de movimientos a `services/api/src/ledger-routes.ts`. El módulo expone registros separados de cuentas y transacciones para conservar el orden relativo original respecto a las rutas de preferencias. `openAccountTransactions` permanece en `app.ts` y se inyecta como dependencia porque otros flujos lo reutilizan.

La lógica de consulta (`transaction-query.ts`), la edición segura (`transaction-update.ts`) y el acceso a Actual no cambian. Las importaciones CSV/OFX y el preview/commit de transferencias siguen en `app.ts`.

Medición sobre la rama de trabajo a partir de `main` en `01d76116e332366fa649937ba5065cc8a6a67fec`:

| Fichero | Antes | Después |
|---|---:|---:|
| `services/api/src/app.ts` | 913 líneas · 44.678 bytes | 849 líneas · 40.404 bytes |
| `services/api/src/ledger-routes.ts` | No existía | 149 líneas · 7034 bytes |

Las cuatro rutas y `TransactionQuerySchema` se trasladan literalmente. No se modifican el límite de escaneo de 100.000, la paginación, los rangos mensuales ni el heap acotado.

## Extracción de simulación y proyección — issue #183

La extracción traslada las rutas de previsión, previsualización conversacional y flujo de caja a `services/api/src/simulation-routes.ts`. Los algoritmos siguen en `finance-core`, `planning-conversation.ts` y `cash-flow-service.ts`; los esquemas persistentes, almacenes y permisos no cambian. Las dependencias se tipan reutilizando los contratos de los dos servicios existentes y un contrato mínimo para la previsión.

Medición sobre la rama de trabajo a partir de `main` en `094ad585964f03c4ea2f5d7f76be80991c847d7f`:

| Fichero | Antes | Después |
|---|---:|---:|
| `services/api/src/app.ts` | 849 líneas · 40.404 bytes | 797 líneas · 37.645 bytes |
| `services/api/src/simulation-routes.ts` | No existía | 128 líneas · 5358 bytes |

Los tres handlers y los dos schemas se trasladan literalmente. Las simulaciones y previews mantienen su carácter no persistente y no modifican Actual Budget.

## Extracción del asistente local — issue #185

Las rutas de estado, chat y búsqueda web consentida se trasladan a `services/api/src/assistant-routes.ts`, registrado como plugin Fastify desde `buildApp`. El composition root conserva la creación de clientes, configuración, límites temporales y funciones compartidas; el plugin recibe un contrato explícito y tipado para repositorio de lectura, ámbitos, preferencias, lectura agregada, modelo local, búsqueda y saneamiento de errores.

Medición sobre el `main` actual antes de la extracción y la rama sincronizada:

| Fichero | Antes | Después |
|---|---:|---:|
| `services/api/src/app.ts` | 844 líneas · 37.590 bytes | 668 líneas · 29.692 bytes |
| `services/api/src/assistant-routes.ts` | No existía | 202 líneas · 10.249 bytes |

La extracción no cambia métodos, URLs, esquemas, payloads, respuestas, códigos HTTP ni persistencia. El chat local sigue enviando únicamente agregados calculados por backend a Ollama y no adquiere herramientas ni permisos de escritura. La capa `ai-provider.ts`, `ai-provider-registry.ts` y `openai-provider.ts` separa contrato, registro/adaptador local y adaptador cloud. En la entrega original, el chat general de OpenAI procesaba únicamente preguntas públicas o sintéticas confirmadas, sin consultar repositorios financieros. La posterior selección personal conserva un flujo y una autorización independientes, descritos en [Privacidad](privacy.md#compartir-mis-datos). La búsqueda continúa desactivada por defecto, con consentimiento explícito, allowlist, límites y control de frecuencia.
