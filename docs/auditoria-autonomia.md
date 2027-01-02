# Autonomía del usuario en Personal Budget

Este diagnóstico recoge la situación **anterior a los cambios**. Para consultar las acciones ya integradas y sus límites, consulta [Gestión de datos](usage.md#gestionar-los-datos-desde-personal-budget) y [Lanzador para Windows](installation.md#lanzador-para-windows).

Revisión de la versión `021199d` y del SDK `@actual-app/api` 26.12.0. El objetivo evaluado es poder operar desde Personal Budget sin abrir otra interfaz financiera ni administrar servicios a mano.

**Veredicto.** El recorrido básico de una instalación ya preparada se puede hacer desde la web. Falta resolver incidencias, corregir errores cotidianos y administrar todo el ciclo de vida de los datos. No encontré una redirección obligatoria a la web de Actual en ese recorrido. En varios casos ni siquiera hay un procedimiento externo admitido. Abrir Actual por separado no garantiza que Personal Budget pueda usar el resultado.

## Flujos y prioridades propuestas

| Prioridad | Situación | Qué permite Personal Budget y dónde se detiene | Evidencia |
|---|---|---|---|
| P0 | Arrancar o recuperar un servicio caído | La instalación genera la contraseña y permite crear el primer presupuesto desde la web. Preparación, inicialización, arranque diario y reparación siguen dependiendo de WSL, Docker y comandos. Si la web está caída, hace falta un lanzador independiente. | [Instalación](installation.md#3-conectar-actual-budget), [diagnóstico](troubleshooting.md) |
| P0 | Se interrumpe el alta o la conexión inicial | Consultar estado no resuelve una operación que permanece pendiente. Se bloquean creación, conexión, activación, copia y restauración. Falta un flujo para verificar el resultado y recuperar el acceso sin repetir escrituras ni borrar marcadores. | [Diagnóstico](troubleshooting.md#3-actual-budget-no-abre), [control de contexto](../services/api/src/budget-context.ts#L116) |
| P1 | Registrar dos veces un gasto o elegir la cuenta equivocada | Hay alta, edición, categorización y traspasos. Faltan borrar, fusionar duplicados y cambiar la cuenta de origen. Una nueva importación no deshace el envío anterior. | [Edición](../services/api/src/transaction-update.ts#L10), [importación](transactions-and-imports.md) |
| P1 | Dividir una compra o corregir un traspaso | Se pueden editar partes existentes. Faltan crear o deshacer un desglose y añadir o quitar partes. No se puede invertir un traspaso enlazado ni cambiar sus cuentas desde el editor. | [Editor](../apps/web/src/MovementManager.tsx#L355), [contrato de edición](../services/api/src/transaction-update.ts#L10) |
| P1 | Cuadrar una cuenta con el extracto | La marca «Conciliado» escribe `cleared`. La detección de duplicados al importar tampoco verifica el saldo de cierre. Falta introducir saldo y fecha de corte, ver diferencias y confirmar el cierre. | [Editor](../apps/web/src/MovementManager.tsx#L171), [modelo](../packages/finance-core/src/domain.ts#L111) |
| P1 | Dejar de usar una cuenta | Se puede crear, renombrar, reabrir o excluir del análisis. Faltan cerrar con tratamiento del saldo, eliminar una cuenta creada por error y gestionar grupos de cuentas. | [Cuentas](../apps/web/src/AccountsPanel.tsx), [adaptador](../services/actual-adapter/src/actual-api-contract.ts#L85) |
| P1 | Añadir un segundo presupuesto | Configuración cambia entre los ya disponibles localmente. Crear o conectar exige instalación vacía. La conexión descarta cifrados y nombres repetidos. Faltan alta adicional, incorporación posterior, renombrado y baja desde la web. | [Condiciones de alta](../services/api/src/budget-context.ts#L119), [conexión](../services/api/src/budget-context.ts#L164), [selector](../apps/web/src/SettingsCenter.tsx#L250) |
| P1 | Recuperar una instalación sin presupuesto activo | Hay creación y restauración supervisadas en instalaciones compatibles. Configuración requiere contexto activo y una copia elegible. No cubre el rescate desde cero ni migraciones entre imágenes incompatibles. Las guías de uso y copias aún remiten a restauración externa. | [Interfaz](../apps/web/src/BackupInventory.tsx#L120), [rutas](../services/api/src/backup-maintenance-routes.ts#L22), [guía](backup-restore.md), [compatibilidad](hardened-actual.md) |
| P2 | Reorganizar categorías y presupuesto mensual | El catálogo crea y renombra elementos visibles. Los nuevos grupos son de gasto. Faltan ocultar, recuperar, mover y eliminar categorías, configurar arrastres, reservar para el siguiente mes y aplicar plantillas de Actual. Sí se puede editar la asignación mensual. | [Catálogo](../apps/web/src/category-catalog.ts#L34), [operaciones](../services/actual-adapter/src/actual-api-contract.ts#L90) |
| P2 | Automatizar operaciones repetidas | Los compromisos y las sugerencias locales no administran las reglas ni las operaciones programadas de Actual. Faltan gestión de beneficiarios, fusiones y etiquetas del motor. | [Planificación](../services/api/src/planning-routes.ts), [contrato](../services/actual-adapter/src/actual-api-contract.ts#L71) |
| P2 | Traer movimientos bancarios | CSV, OFX y QFX compatibles tienen flujo propio. Se depende del banco para descargar el archivo. Faltan conexión bancaria integrada, QIF y CAMT. La bandeja vigilada exige configurar carpetas en `.env` y reiniciar. | [Formatos y bandeja](transactions-and-imports.md#formatos-admitidos) |

## Qué se puede resolver manteniendo Actual como motor

El contrato del adaptador es más pequeño que la API oficial instalada. En las declaraciones de `@actual-app/api/@types/methods.d.ts` figuran `deleteTransaction`, `mergeTransactions`, `closeAccount`, `deleteAccount`, `createAccountGroup`, `deleteCategory`, `mergePayees`, `createRule`, `createSchedule`, `setBudgetCarryover`, `holdBudgetForNextMonth` y `applyCategoryTemplate`. No están expuestas en el [contrato actual](../services/actual-adapter/src/actual-api-contract.ts#L71). La existencia del método permite investigar su integración. Hay que validar sus restricciones y efectos con la versión instalada antes de habilitarlo.

El servidor, la caché del SDK y la sincronización sostienen el libro financiero. Personal Budget mantiene además estado propio por presupuesto, incluidos planificación y documentos. Sustituir Actual exigiría migrar y verificar ambos conjuntos. Las claves de IA y la configuración avanzada de proveedores también se gestionan fuera de la web, pero son opcionales para las operaciones financieras básicas. Véanse [configuración](configuration.md) y [contenido de la copia](backup-restore.md#qué-se-incluye).

## Pruebas de aceptación recomendadas

1. Desde un equipo preparado y con los servicios detenidos, abrir Personal Budget, diagnosticar el arranque y llegar al resumen sin terminal.
2. Interrumpir el alta después de escribir en el servidor. Recuperar el presupuesto correcto una sola vez. Si hay ambigüedad, conservar datos y ofrecer recuperación asistida.
3. Corregir un duplicado manual y otro importado, dividir una compra y corregir un traspaso. Verificar saldos, historial y ausencia de apuntes huérfanos después de reiniciar.
4. Cuadrar el saldo con un extracto, cerrar una cuenta con saldo pendiente y reabrirla conservando el historial.
5. Crear dos presupuestos, alternar entre ellos y recuperar una copia compatible desde el inicio. Verificar aislamiento, documentos y preferencias, con aviso explícito si la restauración sustituye todos los presupuestos.

## Alcance de la comprobación

Inspección de interfaz, rutas, adaptador, SDK instalado y documentación. Pasaron 119 pruebas de Vitest en 11 archivos sobre primer presupuesto, conexión, reapertura, categorías, edición y restauración. Se ejecutaron con Node 24.22.3, distinto del 26.15.1 fijado por el proyecto. No se realizó una instalación limpia, una restauración real ni una sesión con banco o servidor Actual en vivo. Las prioridades se basan en el impacto de quedar bloqueado o sin poder corregir datos, sin métricas de frecuencia.
