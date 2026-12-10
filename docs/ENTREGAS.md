# Política de entregas

La entrega 5.9.4 publica la web, Android y Windows con la misma versión. Incluye APK con código 5940 e instalador Windows; el portable no se publica. Corrige la administración del personal en una copia «Local independiente»: la tabla `members` nunca se replica, pero la copia la bloqueaba igual, un conflicto antiguo detenía las escrituras y la pantalla pedía la plataforma central. Como los clientes nativos se recompilan en esta entrega, los equipos ya instalados reciben el arreglo al actualizarse. Se conserva el grafo publicado de 5.9.3 en `web-releases/previous.json`, así que las pestañas abiertas en esa versión siguen cargando sus pantallas diferidas. La migración de copia local y la gestión Android se verifican antes de publicar.

## Web reproducible

`package-lock.json` fija las dependencias. Ejecuta `npm ci` y `npm run verify` sobre un checkout limpio. La compilación usa `src/`, `lib/`, `vendor/`, `public/` y la configuración versionada. `dist/release.json` guarda la versión, una huella de las entradas y las huellas de los recursos actuales. No incluye datos del gimnasio ni secretos.

GitHub Actions publica el mismo `dist/` generado y verificado en su trabajo de comprobación. Una modificación directa de los archivos compilados se reemplaza durante la compilación.

## Retención de recursos

Se distribuyen dos conjuntos: el actual y el descrito en `web-releases/previous.json`. Para 5.5.3 se conserva el grafo completo publicado de 5.5.2. Esto permite que sus pestañas abiertas soliciten sus pantallas diferidas tras actualizar. Las sesiones de versiones anteriores deben recargarse.

Los lectores QR referenciados por clientes existentes se conservan además en `web-releases/compatibility.json`. La compilación entrega **todos** los recursos emitidos por Vite y valida las importaciones de JavaScript mediante su árbol de sintaxis, incluidas las cadenas entre comillas invertidas. No se eliminan archivos de la compilación actual basándose en una búsqueda textual.

Durante la recuperación de 4.5.7 se conserva también la interfaz 4.5.5 en ese manifiesto, para que los clientes abiertos antes de la actualización puedan seguir cargando sus pantallas.

Para preparar una versión posterior:

1. Desde la versión actual compilada, ejecuta `npm run release:retain` para guardar su manifiesto como versión anterior.
2. Actualiza la versión, los enlaces de descarga y los manifiestos de los clientes.
3. Ejecuta `npm run verify` y versiona fuente, lockfile, manifiesto de retención y compilación.
4. Compila los clientes, comprueba sus arranques y publica sus instaladores antes de desplegar los nuevos enlaces web.

La compilación comprueba las huellas de los recursos retenidos, genera y comprime la nueva interfaz en staging y solo entonces actualiza `dist/`. Los archivos obsoletos se eliminan únicamente de `dist/assets/`. Los APK y EXE se alojan en GitHub Releases; `dist/descargas/` deja de contener instaladores antiguos.

## Android y Windows

La entrega 5.5.3 añade el selector de código de país en el WhatsApp del socio, con Bolivia (+591) por defecto, en el alta de socios y en el alta desde Caja. Un número guardado sin código reconocible se conserva entero y la ficha lo marca, en lugar de anteponerle el código por defecto y cambiarlo sin aviso. Con el número completo, el botón de WhatsApp de «Planes por vencer» y el envío de la credencial abren el chat del socio. Incluye APK Android (código 5530), instalador y portable Windows 5.5.3. Las huellas de los binarios figuran en `client-releases/5.5.3.json` y `client-releases/GymPASS-5.5.3-SHA256.txt`.

La entrega 5.5.2 corrigió la aplicación móvil y la web sin publicar instaladores independientes; sus cambios se incluyen en los clientes 5.5.3. Incluye la replicación de `renewal_contacts`, que arregla «Planes por vencer» en el teléfono; el personal que se lee de la copia local en lugar de la plataforma; el botón de descarga en el enlace de credencial; y los botones de renovación que ya no parten el texto en pantallas estrechas. Los clientes nuevos anuncian `X-GymPASS-Renewal-Contacts: 1`; los anteriores reciben la copia sin esa tabla y siguen sincronizando.

La entrega 5.5.1 se prepara desde los clientes 5.5.0 con `client-releases/5.5.1-native.patch`. Comprueba primero con `git apply --check --ignore-space-change --directory=acceso pagina/gympass/client-releases/5.5.1-native.patch` desde `GymPASS/` y después aplica sin `--check`. Incluye el soporte por WhatsApp, la migración 028 de cierre a las 23:59, la actualización de copias Android y su mantenimiento periódico sin conexión. Las claves de firma y los datos quedan fuera del parche.

La entrega 5.5.0 se prepara desde los clientes 5.4.0 con `client-releases/5.5.0-native.patch`. Comprueba primero con `git apply --check --ignore-space-change --directory=acceso pagina/gympass/client-releases/5.5.0-native.patch` desde `GymPASS/` y después aplica sin `--check`. Incluye la migración 027, la ampliación de las copias móviles guardadas, los tres avisos y el catálogo que crece con la página. Los clientes anuncian `X-GymPASS-Session-Plans: 1`; las versiones anteriores reciben un esquema sin las columnas nuevas y sus ediciones preservan el plazo guardado en la nube.

La entrega 5.4.0 recompila ambos clientes. El parche `client-releases/5.4.0-native.patch` se aplica sobre las fuentes nativas 5.3.0 con `git apply --check --ignore-space-change --directory=acceso pagina/gympass/client-releases/5.4.0-native.patch`, desde `GymPASS/`, y después con el mismo comando sin `--check`. Incluye las fuentes compartidas actualizadas de 5.3.1/5.3.2, la migración 026, las pruebas y la voz nativa Android. El runtime de Windows incorpora los trabajadores de respaldo y de conteo, con sus importaciones adaptadas a JavaScript.

Las entregas 5.3.1 y 5.3.2 cambian web y servidor y conservan el protocolo de las aplicaciones 5.3.0. No requieren recompilar instaladores ni cambiar los enlaces de esa entrega. Las comprobaciones de sincronización incluyen el esquema de clientes anteriores.

Los proyectos locales de clientes se conservan en `GymPASS/acceso/mobile` y `GymPASS/acceso/desktop`. La copia local de `src/`, `lib/` y el servidor compartido debe coincidir con este repositorio antes de preparar el runtime de Windows. Las claves de licencia y firma permanecen fuera de Git.

Los cambios nativos de 5.0.0 a 5.1.0 están en `client-releases/5.1.0-native.patch`, incluidas sus pruebas, fuentes compartidas y versiones. Sobre las fuentes locales 5.0.0, aplica primero `git apply --check --directory=acceso pagina/gympass/client-releases/5.1.0-native.patch` desde `GymPASS/` y después el mismo comando sin `--check`. Los parches anteriores se conservan para las instalaciones de desarrollo más antiguas. Los parches no contienen datos ni claves.

El script Android compila además la interfaz de gestión con `scripts/build-mobile-web.mjs` y la incorpora al APK mediante el plugin `with-offline-management.cjs`. No se incluyen datos de gimnasios en esos recursos.

Los cambios de clientes de 5.1.0 a 5.1.1 están en `client-releases/5.1.1-native.patch`; se aplica después del parche 5.1.0 con el mismo procedimiento. Incluye los WAV nuevos del lector Android.

Los cambios de 5.1.1 a 5.2.0 están en `client-releases/5.2.0-native.patch`. Incluyen la migración 024 de apariencia por gimnasio, la actualización de copias Android anteriores sin conexión, el sondeo de diez segundos y el uso de la copia sincronizada de Windows para las conexiones remotas anteriores.

Android se compila con `mobile/scripts/build-android.ps1`, reutilizando la firma existente. Antes de publicar, ejecuta `node scripts/check-android-start.mjs RUTA_AL_APK emulator-5554`: instala únicamente en emulador y comprueba dos arranques en frío. Verifica que el certificado coincida con la versión anterior.

Windows se prepara con `npm run dist:desktop` desde el proyecto local. Comprueba el arranque del ejecutable generado y conserva la política de firma existente. Las entregas actuales publican el APK, el instalador Windows y un archivo SHA-256 en la misma entrega; el portable queda fuera. No sustituyas silenciosamente un archivo ya publicado por otro con el mismo nombre.

Los cambios nativos de 5.2.0 a 5.2.1 están en `client-releases/5.2.1-native.patch`, incluidas las restricciones de respaldos y sus pruebas. Se aplica después de los parches anteriores.

Los cambios de clientes de 5.2.1 a 5.2.2 están en `client-releases/5.2.2-native.patch`. Incluyen el lector persistente al navegar, la recuperación de cámara y la apertura directa de WhatsApp en Windows con alternativa web. Al aplicar este parche desde `GymPASS/`, utiliza `git apply --check --ignore-space-change --directory=acceso pagina/gympass/client-releases/5.2.2-native.patch` y después el mismo comando sin `--check` para admitir las fuentes locales con finales de línea CRLF.

Los cambios de 5.2.2 a 5.3.0 están en `client-releases/5.3.0-native.patch`, incluida la migración 025 de costos, la gestión sin conexión, la compatibilidad de sincronización y sus pruebas. Se aplica con el mismo procedimiento. Los clientes nuevos anuncian `X-GymPASS-Product-Costs: 1`; los anteriores reciben su esquema compatible y sus ediciones conservan los costos de la nube.
