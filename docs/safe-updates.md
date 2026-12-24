# Actual Budget: actualización segura y recuperación

**La ruta endurecida de Actual 26.12.0 se encuentra en preparación.** Todavía no existe un digest publicado y aprobado como destino de instalación, actualización o recuperación. No inicies una migración nueva ni arranques una imagen oficial o Debian anterior como alternativa de recuperación. Conserva tu configuración, los datos y las copias existentes.

## Política de actualización

La configuración instalada anterior conserva temporalmente la referencia 26.10.0 de Compose o la que ya hubiera configurado el usuario. La ruta histórica 26.10.0 → 26.11.0 → 26.12.0 no constituye una migración aprobada a la variante endurecida. La nueva aceptación recupera datos sintéticos únicamente sobre la misma imagen endurecida, no sobre una imagen anterior.

El servidor y SDK objetivo son 26.12.0. No se admite deducir una transición por la versión numérica: debe validarse el objeto de imagen exacto y demostrar la compatibilidad del origen y el destino.

## Preflight

La futura comprobación previa identificará la imagen aprobada, su plataforma y el contenedor en ejecución, verificará la compatibilidad de origen y destino, la disponibilidad de una copia cifrada y el espacio necesario. No se ofrece actualmente una orden de transición a la variante endurecida.

No cambies el archivo `.env` ni el volumen para intentar forzar una actualización.

## Aplicar una actualización

No hay una transición a la variante endurecida aprobada para ejecutar sobre instalaciones anteriores. La actualización se documentará cuando exista un digest publicado y la evidencia concreta de compatibilidad. No se ofrece una reversión automática a una imagen distinta.

## Recuperación explícita tras una actualización fallida

Conserva el directorio de datos, el archivo `.env`, la información de estado de la actualización, las copias cifradas y sus claves. No sustituyas esos archivos ni elimines copias para intentar iniciar de nuevo el servidor.

La recuperación de datos anteriores requiere una ruta expresamente comprobada. Una recuperación sobre la misma imagen endurecida no acredita que un archivo de procedencia anterior pueda restaurarse en otro runtime. No se utilizará el arranque de una imagen oficial o Debian antigua como método de recuperación.

## Qué comprobar después

Una vez aprobada una recuperación, verifica que se conservan la identidad del presupuesto, sus cuentas, fechas, importes, categorías y movimientos vinculados. Comprueba también tus preferencias y documentos de Personal Budget. No utilices datos reales para validar una imagen de laboratorio.

## Digest de imagen y versiones del proyecto

El número 26.12.0 por sí solo no identifica una compilación. El digest de distribución identifica el contenido de la imagen publicada y su plataforma; el identificador de configuración del contenedor permite comprobar qué imagen exacta está en ejecución. La [variante endurecida](hardened-actual.md) se vinculará a esa evidencia antes de convertirse en destino de instalación.

La etiqueta local de construcción no es una imagen publicada ni una referencia inmutable para usuarios.

## Instalaciones existentes y permisos del volumen

Conserva `.env`, `.local` y las rutas personalizadas de datos. No cambies propietarios, permisos, volúmenes ni la referencia de imagen para intentar adoptar el candidato. La configuración de instalaciones existentes no se modifica en esta etapa.

### Parches locales del servidor

Los parches Debian de la ruta anterior se conservan temporalmente en el código para no modificar automáticamente una instalación existente. No son un destino de una nueva instalación, migración o recuperación. El objetivo es una imagen Alpine endurecida, con ejecución sin privilegios, raíz de solo lectura y comprobación de procedencia antes del inicio. Consulta [su estado y límites](hardened-actual.md#límite-del-candidato).
