# Desarrollo para principiantes

Esta guía explica cómo orientarte en el repositorio y ejecutar el proyecto en modo desarrollo. Si solo quieres utilizar Personal Budget, sigue [Instalación](installation.md) y no necesitas estos comandos.

## 1. Preparar el entorno

Entorno objetivo: Windows + WSL2 con Ubuntu, Node.js 26.15.1, npm 12.2.3, Git y Docker/Compose.

Mantén el checkout dentro del filesystem Linux de WSL, por ejemplo `~/projects/personal-budget`. No uses datos financieros reales en pruebas, fixtures, capturas ni logs.

## 2. Entender las carpetas

```text
personal-budget/
├── apps/
│   └── web/                 # Interfaz React + Vite
├── services/
│   ├── api/                 # API local Fastify
│   ├── actual-adapter/      # Integración oficial con Actual
│   └── mcp/                 # Servidor MCP por stdio
├── packages/
│   ├── app-config/         # Configuración neutral compartida
│   └── finance-core/        # Dominio financiero y cálculos puros
├── scripts/                 # Diagnóstico, runtime, backup y actualización
├── docs/                    # Documentación funcional y técnica
├── compose.yaml             # Servicio Actual Budget
├── package.json             # Workspaces y comandos raíz
└── package-lock.json        # Árbol reproducible de dependencias
```

### Qué hace cada workspace

| Workspace | Responsabilidad | Qué no debe hacer |
|---|---|---|
| `packages/app-config` | Validaciones de configuración reutilizadas por la API y Vite. | Depender de workspaces de aplicación o servicios. |
| `packages/finance-core` | Tipos neutrales, contratos financieros, validaciones y cálculos deterministas. | Depender de React, Fastify o del SDK de Actual. |
| `packages/statement-import` | Lectura determinista de CSV y OFX compartida por web y API. | Depender de otros workspaces o acceder al libro financiero. |
| `services/actual-adapter` | Encapsular `@actual-app/api`, mapear datos y errores de Actual. | Propagar tipos crudos del SDK a la web o al núcleo. |
| `services/api` | Exponer endpoints Fastify, validar entradas, aplicar ámbito y coordinar dominio/adaptador. | Acceder directamente a SQLite de Actual o permitir herramientas arbitrarias a modelos. |
| `apps/web` | Interfaz React/Vite y consumo de la API local. | Conectarse directamente al almacén financiero o a proveedores externos. |
| `services/mcp` | Publicar herramientas y prompts MCP acotados sobre la API local. | Ofrecer shell, SQL libre, filesystem o escrituras no autorizadas. |

Para entender dependencias y flujos, lee [Arquitectura](architecture.md) y [Contratos del proveedor](provider-contracts.md).

## 3. Instalar dependencias

```bash
nvm install
nvm use
npm install --global npm@12.2.3
npm ci
```

## 4. Ejecutar en modo desarrollo

Para desarrollar la interfaz y la API, utiliza una sola terminal desde la raíz:

```bash
npm run dev
```

Este comando compila primero `app-config` e inicia `dev:api` y `dev:web` en paralelo. La API compila además `finance-core` y `actual-adapter`; después arranca Fastify con recarga de cambios. Vite sirve la interfaz con recarga en caliente.

Abre http://127.0.0.1:5173. La API utiliza http://127.0.0.1:3000.

Para desarrollar con Actual Budget, prepara una instalación aprobada con un presupuesto de desarrollo independiente e inicia el contenedor en otra terminal:

```bash
npm run actual:start
```

Actual no se inicia automáticamente con `npm run dev`. La API de desarrollo valida la configuración y el contenedor endurecido aprobado antes de conectarse, y mantiene una operación exclusiva durante la sesión, incluidas las recargas. Cierra la API de desarrollo antes de una copia o recuperación. Si API o Vite terminan inesperadamente, el supervisor detiene el otro servicio. Pulsa `Ctrl+C` para cerrar ambos. El comando conserva el comportamiento en Windows, WSL2 y Linux.

También puedes iniciar cada parte por separado con `npm run dev:api` y `npm run dev:web`. Para el uso cotidiano sin recarga en caliente, utiliza `npm run start:local`, que compila y sirve el runtime local de producción en el puerto 4173.

## 5. Comandos del proyecto

| Comando | Qué hace |
|---|---|
| `npm ci` | Instala las dependencias exactas del lockfile. |
| `npm run doctor` | Diagnostica requisitos, configuración y servicios. |
| `npm run dev` | Inicia API y frontend en paralelo desde una sola terminal. |
| `npm run dev:api` | Compila las dependencias internas e inicia Fastify en desarrollo. |
| `npm run dev:web` | Inicia Vite con recarga en caliente. |
| `npm run start:local` | Compila y arranca el runtime local de uso diario. |
| `npm run start:built` | Arranca el runtime ya compilado, sin reconstruir. |
| `npm run lint` | Ejecuta ESLint. |
| `npm run typecheck` | Comprueba tipos de API, web y tests y construye dependencias internas. |
| `npm run test` | Ejecuta Vitest. |
| `npm run test:coverage` | Ejecuta Vitest con cobertura y umbrales de lógica, servicios y utilidades. |
| `npm run test:coverage:web` | Prueba componentes React en Chromium y mide la cobertura TSX en `coverage/react`. Requiere Chromium instalado con `npm run setup:e2e` o indicado con `PERSONAL_BUDGET_CHROMIUM_PATH`. Los casos E2E se informan aparte. |
| `npm run test:scripts` | Ejecuta las pruebas independientes de scripts con `node:test`. |
| `npm run check` | Ejecuta pruebas Node.js independientes, lint, typecheck y tests Vitest con cobertura. |
| `npm run build` | Construye los workspaces de producción. |
| `npm run audit` | Audita dependencias con umbral moderate. |
| `npm run audit:production` | Audita solo dependencias de producción. |
| `npm run setup:e2e` | Instala Chromium para Playwright en el entorno actual. |
| `npm run test:e2e` | Ejecuta Playwright contra el frontend compilado y API sintética. |
| `npm run validate` | Ejecuta check, build, auditorías y E2E en secuencia. |
| `npm run benchmark:api` | Ejecuta benchmark sintético de API; no usar datos reales. |
| `npm run mcp:serve` | Inicia el servidor MCP por stdio; requiere API local. |

No ejecutes componentes directamente durante una operación de copia o recuperación. Backup, restauración y actualización de Actual tienen efectos sobre datos persistentes. No los ejecutes como comandos de desarrollo sin leer sus guías específicas.

## 6. Validación antes de proponer cambios

Sigue la [guía de contribución](../CONTRIBUTING.md#entorno-y-validación) desde la raíz del repositorio. Usa un entorno aislado para validar integraciones externas.

## 7. Cómo abordar un cambio pequeño

1. Identifica la funcionalidad y lee su documentación.
2. Localiza el componente web, ruta API o contrato de dominio correspondiente.
3. Comprueba si la lógica pertenece a `finance-core`, al adaptador, a la API o a la web.
4. Añade primero una prueba que reproduzca el comportamiento esperado o el defecto.
5. Implementa el cambio mínimo dentro de la responsabilidad correcta.
6. Ejecuta las pruebas relevantes y los controles generales.
7. Revisa el diff para detectar archivos accidentales, secretos o datos reales.
8. Actualiza la documentación y el changelog cuando cambie el comportamiento visible.

## 8. Reglas que no debes romper

- Actual Budget sigue siendo la fuente de verdad financiera.
- No accedas directamente a SQLite ni a los ficheros internos de Actual.
- No importes `@actual-app/api` fuera de `services/actual-adapter` y las excepciones operativas documentadas.
- Usa únicamente datos sintéticos en pruebas con proveedores. Las tareas financieras locales no deben reutilizar la autorización de una selección personal.
- No registres datos sensibles en logs ni fixtures.
- No permitas que un modelo ejecute código, shell o SQL arbitrario.
- Toda escritura debe validar entradas y conservar previsualización/confirmación cuando corresponda.
- Mantén los cálculos monetarios exactos y distingue los datos desconocidos de cero.
- Añade pruebas para límites, fallos y casos de divisas/transferencias.
- No añadas dependencias ni workflows de CI sin justificar y aprobar su necesidad.

Consulta [CONTRIBUTING](../CONTRIBUTING.md), [Privacidad](privacy.md), [Seguridad](../SECURITY.md) y [Mantenibilidad](maintainability.md) antes de abrir una PR.


## Gates de arquitectura y documentación

Antes de abrir una PR, ejecuta:

```bash
npm run quality:repo:test
npm run quality:repo
```

Estas comprobaciones verifican límites entre workspaces, rutas Markdown locales, comandos npm documentados y presupuestos de tamaño para ficheros nuevos o modificados. En CI, la comparación de tamaño utiliza el commit base del PR. No acceden a Actual Budget ni requieren credenciales o datos financieros.
