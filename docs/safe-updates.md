# Actual Budget: actualización segura y recuperación

Actual Budget 26.12.0 endurecido es el único runtime aprobado para nuevas instalaciones y recuperación completa. La referencia inmutable y las plataformas aprobadas están en [la política de runtime](../infrastructure/actual/approved-runtime.json).

## Política de actualización

No se admite una transición por el número de versión. Una actualización futura requiere validar la imagen exacta, su plataforma y la compatibilidad acreditada con los datos del origen y el destino. No hay una transición aprobada desde instalaciones con un digest anterior, tampoco entre dos compilaciones endurecidas de Actual 26.12.0; no se admite volver a otra imagen.

## Preflight

Los comandos de preparación, arranque y copia comprueban la referencia inmutable, el identificador de imagen por plataforma, el contenedor, el usuario y los directorios privados. Una configuración o procedencia incompatible impide continuar. No cambies `.env`, permisos ni el volumen para intentar forzar una transición.

## Aplicar una actualización

No existe actualmente una transición de versión o digest de Actual aprobada. El actualizador rechaza las solicitudes de actualización o rollback sin sustituir el contenedor ni los datos.

## Recuperación explícita tras una actualización fallida

Conserva el directorio de datos, la configuración, las copias cifradas y sus claves. Sigue [Copias y restauración](backup-restore.md) únicamente cuando la copia completa acredite la misma imagen endurecida y plataforma aprobadas.

Si falla una restauración, el procedimiento conserva las copias de seguridad y recupera el estado previo del disco cuando es posible; no inicia una imagen anterior. Consulta el error antes de continuar.

## Qué comprobar después

Verifica la identidad del presupuesto, sus cuentas, fechas, importes, categorías y movimientos vinculados. Comprueba también tus preferencias y documentos de Personal Budget.

## Digest de imagen y versiones del proyecto

El número 26.12.0 por sí solo no identifica una compilación. El digest de distribución identifica el contenido publicado; el identificador de configuración permite comprobar la imagen exacta de cada plataforma. La etiqueta local de construcción no sirve como referencia de instalación. Consulta [Actual endurecido](hardened-actual.md).

## Instalaciones existentes y permisos del volumen

Las nuevas instalaciones mantienen datos privados en `.local/hardened`. Los datos, configuración y copias de instalaciones anteriores, incluidas las del digest endurecido publicado el 25 de diciembre de 2026, se conservan; no se trasladan ni sobrescriben automáticamente. El sistema rechaza una instalación vinculada a otra imagen, aunque indique 26.12.0. No cambies la identidad guardada ni los manifiestos de copia para eludir este control. No cambies propietarios, permisos ni volúmenes para forzar su acceso.

### Parches locales del servidor

La ruta Debian anterior es una referencia histórica, no un destino de instalación, migración o recuperación. La imagen aprobada usa Alpine, un usuario sin privilegios, raíz de solo lectura y comprobaciones de identidad antes del inicio.
