# ADR: Aislamiento del estado propio por presupuesto de Actual

- Estado: Aceptado para la implementación de la issue #229.
- Fecha: 2026-12-09.
- Alcance: una instancia local de Personal Budget, múltiples presupuestos locales de un único servidor Actual.

> Actualización de compatibilidad (25 de diciembre de 2026): la decisión histórica sobre copias v1/v2 no describe la recuperación vigente. Se conservan las copias anteriores, pero no se admiten para restauración. La política de Actual endurecido y la recuperación selectiva v3/v4 se documentan en [Copias y restauración](../backup-restore.md).

## Contexto

Los nueve almacenes JSON propios y los documentos se guardaban en el mismo directorio que el SDK de Actual. El directorio global no expresaba pertenencia a un presupuesto y el backup v2 tampoco. Cambiar solo el presupuesto activo podía mezclar preferencias, objetivos, patrimonio y documentos.

## Decisión

1. **Identidad**: usar cloudFileId (identificador del archivo de Actual) como identidad estable del presupuesto local. Para abrir el presupuesto mediante el SDK se usa groupId (Sync ID). No usar id local del cliente ni el nombre visible. La aplicación calcula una clave opaca SHA-256 con separación de dominio (personal-budget:actual:); los identificadores originales permanecen dentro del backend y no aparecen en endpoints, logs ni UI.
2. **Particionado**: separar la caché del SDK (ACTUAL_DATA_DIR) del estado propio (APP_STATE_DIR). El estado de la aplicación vive en APP_STATE_DIR/budgets/<sha256>/; cada partición tiene un marcador de identidad. Las rutas de estado resuelven la partición activa en cada petición.
3. **Ciclo de vida**: una sola sesión del SDK está abierta. Un cambio bloquea nuevas peticiones, drena las existentes, cierra la sesión anterior, carga y verifica el nuevo presupuesto, y solo entonces publica el contexto activo. Ante fallo se intenta reabrir el presupuesto anterior; si no puede verificarse, se deja sin presupuesto activo.
4. **Selección**: solo se anuncian presupuestos locales que devuelve getBudgets() y que no tengan state=remote. No se acepta un nombre ni un identificador de Actual desde el cliente: la API recibe la clave opaca calculada localmente.
5. **Migración**: los archivos globales heredados se copian (no se mueven ni borran) al primer presupuesto inequívocamente seleccionado. Se valida JSON, tipo de fichero, symlinks y el inventario documental antes de instalar de forma atómica una partición con marcador. Si la partición ya existe sin marcador, o la identidad no es única, falla sin sobrescribir.
6. **Restauración**: los backups nuevos deben identificar cada partición y permitir restaurar una sola sin alterar las demás. Los formatos v1/v2 siguen siendo legibles; su estado plano se conserva como legado y solo se adopta mediante la migración explícita al presupuesto inequívoco.

## Alternativas consideradas

- Nombre del presupuesto: rechazado porque puede cambiar y no es único.
- id local de Actual: rechazado porque es una identidad de caché específica del cliente/dispositivo.
- Compartir el estado propio global: rechazado porque contamina presupuestos y hace insegura la restauración selectiva.
- Cambiar el presupuesto activo sin drenar peticiones: rechazado por carreras entre escrituras/lecturas del estado y operaciones SDK.

## Consecuencias

- Los directorios de caché SDK y estado propio quedan separados.
- Cambiar de presupuesto requiere cerrar y crear una sesión SDK; la UI debe esperar a la confirmación del backend.
- El estado legado permanece intacto hasta que se complete y verifique la migración.
- Los backups necesitan inventario por clave de presupuesto y un modo de restauración selectiva sin tocar el volumen Actual.
