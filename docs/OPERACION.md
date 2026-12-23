# Operación de GymPASS

## Configuración del servidor

| Variable | Uso |
| --- | --- |
| `PUBLIC_ORIGIN` | Origen HTTPS exacto, por ejemplo `https://gympass.site`. |
| `GYMPASS_DATA_DIR` | Directorio persistente absoluto, fuera de `public_html` y del código. |
| `PORT` | Puerto asignado por cPanel. |
| `GYMPASS_MAX_OPEN` | Máximo de gimnasios abiertos simultáneamente; predeterminado 32. |
| `GYMPASS_LANDING_HOSTS` | Nombres, separados por comas, que sirven la landing en su raiz; predeterminado `landing.gympass.site,info.gympass.site`. |
| `GYMPASS_DOWNLOADS_DIR` | Directorio de los instaladores que ofrece la pagina; predeterminado `descargas` dentro de `GYMPASS_DATA_DIR`. |
| `GYMPASS_TRUSTED_PROXIES` | IP o redes CIDR de proxies confiables, separadas por comas; vacío por defecto. |

La landing publica se sirve en `https://gympass.site/info`. La misma pagina responde en la raiz de los nombres de `GYMPASS_LANDING_HOSTS`, si alguno llega a existir como subdominio. El resto de rutas entrega la aplicacion.

La protección del login cuenta fallos por cuenta normalizada y por combinación de cuenta y cliente. Web y móvil comparten el límite de 30 intentos fallidos en 15 minutos. Los accesos correctos no consumen el cupo. Los intentos simultáneos también se reservan y las respuestas 429 incluyen `Retry-After`.

`X-Forwarded-For` se ignora cuando la conexión no viene de un proxy configurado. La cadena se recorre de derecha a izquierda hasta el primer salto no confiable. Configura únicamente las direcciones verificadas con el proveedor y asegúrate de que el proxy sobrescribe o añade correctamente la dirección real. No uses una red abierta como `0.0.0.0/0`. La corrección de aislamiento entre cuentas funciona también con la configuración vacía.

## Despliegue automático

En GitHub Actions deben existir los secretos `NAMECHEAP_HOST`, `NAMECHEAP_USER`, `NAMECHEAP_SSH_KEY`, `NAMECHEAP_KNOWN_HOSTS`, `NAMECHEAP_APP_ROOT` y `NAMECHEAP_NODE_ENV`. Verifica las claves SSH del servidor antes de guardarlas.

Las variables son `NAMECHEAP_PORT` (21098 por defecto) y `NAMECHEAP_DEPLOY_ENABLED` (`true` habilita el despliegue de `main`). El workflow instala con el lockfile, verifica tipos, compila, ejecuta las pruebas y transfiere el artefacto verificado. Conserva una copia del código anterior en `~/gympass-code-backups` y deja solo las dos últimas: el directorio no lo poda nadie más y la cuenta tiene espacio limitado.

Para activarlo en el repositorio `DiegoVZ1305/gympass`, abre **Settings → Secrets and variables → Actions**. En **Variables** crea `NAMECHEAP_DEPLOY_ENABLED=true` y, si hace falta, `NAMECHEAP_PORT=21098`. En **Secrets** crea los seis secretos indicados arriba. `NAMECHEAP_HOST` debe ser el servidor SSH de Namecheap (normalmente `serverXXX.web-hosting.com`, no necesariamente el dominio); `NAMECHEAP_APP_ROOT` es la raíz absoluta de la aplicación Node.js y `NAMECHEAP_NODE_ENV` es la ruta absoluta al `bin/activate` del entorno Node.js que muestra cPanel. La clave privada nunca se guarda en el repositorio.

Después de guardar los secretos, ejecuta **Actions → Verificar y desplegar Namecheap → Run workflow** sobre `main`. El trabajo `verify` debe terminar correctamente y luego `deploy` debe pasar de `skipped` a `success`. Cada push posterior a `main` repetirá la verificación y, si pasa, actualizará `gympass.site` por SSH.

El directorio público `dist/` se sincroniza con eliminación de archivos obsoletos. Los datos, fotos privadas, bases y configuración de cPanel deben estar fuera de ese directorio. El resto de la aplicación se sincroniza sin eliminar datos.

## Instaladores de la pagina

Los botones de descarga de la aplicacion apuntan a `https://gympass.site/descargas/GymPASS-Android-<version>.apk` y `.../GymPASS-Setup-<version>.exe`. El servidor los entrega desde `GYMPASS_DOWNLOADS_DIR` por partes y admite reanudar una descarga cortada.

Ese directorio esta fuera de `dist/` a proposito: el despliegue sincroniza `dist/` con borrado y eliminaria cada entrega. No hace falta crearlo a mano; la primera subida lo crea.

La pagina no lleva ninguna version fija: pregunta a `/api/downloads` que hay en el disco y ofrece la mas nueva de cada sistema. Si un sistema no tiene instalador subido, su boton no aparece.

Al publicar una version, entra como superadministrador en **Instaladores**:

1. Sube el `.apk` y el `.exe` con el nombre que les da la compilacion, sin renombrar. La barra muestra el avance; no cierres la pestaña hasta que termine.
2. Comprueba con **Probar la descarga** que el archivo llega completo.
3. Borra las versiones anteriores que ya nadie necesite: cada pareja ocupa unos 215 MB.

El servidor solo acepta y solo publica nombres con la forma `GymPASS-Android-<version>.apk` y `GymPASS-Setup-<version>.exe`, y rechaza cualquier otro antes de escribir en el disco. Solo el superadministrador puede subir o borrar, y cada operacion queda en el registro de actividad. Subir el mismo nombre otra vez reemplaza el archivo completo, asi que publicar una firma nueva de la misma version no deja restos.

Tambien se pueden dejar los archivos directamente en ese directorio por SFTP: el resultado es el mismo.

Tras publicar, comprueba `/api/health`, `/release.json` y el login. `npm run check:realtime-host` verifica si el hosting permite WebSocket; el sondeo HTTP permanece como respaldo.

## Secciones del panel central

El superadministrador trabaja por secciones: **Gimnasios** (la lista, con crear, editar, soporte y respaldos de cada uno), **Socios**, **Mensualidades**, **Instaladores**, **Avisos** y **Mantenimiento** (copia de plataforma y registro de actividad). La fila de arriba solo lleva la accion principal de la seccion abierta. En un telefono las pestañas se deslizan en horizontal y solo la activa muestra su nombre.

Una cuenta que no es superadministrador no ve secciones: entra directamente a elegir entre sus gimnasios.

## Avisos a los gimnasios

En el panel del superadministrador, cada tarjeta muestra **Socios registrados**. El número incluye socios activos, inactivos y con plan vencido; excluye personal y socios eliminados. Se vuelve a consultar al pulsar **Actualizar gimnasios** y al regresar al listado. También aparece al consultar gimnasios archivados o dados de baja. **No disponible** indica que no pudo leerse una base, y se distingue de un gimnasio con cero socios. Las cuentas de gimnasio no reciben estos totales centrales.

El superadministrador envía un aviso desde el panel de gimnasios, en **Avisos**: un título, el mensaje, su importancia, los días que permanece visible y los gimnasios que lo reciben (todos o una selección). Llega a la campana de alertas de cada gimnasio junto a sus propias alertas y se distingue con el icono de megáfono.

El aviso desaparece solo al cumplirse el plazo; **Retirar** lo quita antes y conserva el registro. Marcarlo como leído solo apaga el distintivo de quien lo leyó. Los avisos se consultan contra el servidor: las copias locales sin conexión de Windows y Android no los muestran hasta volver a conectarse.

## Respaldos y actualización

Solo el superadministrador administra respaldos. La sección **Respaldos** de su panel reúne las dos formas de respaldar. Arriba, **Copia de todo GymPASS** prepara una sola copia coordinada del registro central y de todos los gimnasios, tomada en el mismo instante; pide la contraseña del superadministrador y se descarga como un `.tar.gz`. Debajo, **Copia de cada gimnasio** da una fila por gimnasio con su última copia y su número de copias: desde ahí se crea, se descarga y se importa la copia de ese gimnasio, en su propio archivo `.gympassbackup`.

**Crear copia de cada gimnasio** hace una ronda: crea una copia por gimnasio, de a una y en archivos separados, para descargarlas y restaurarlas por separado. Un gimnasio que falle no detiene a los demás y aparece al final en el aviso. Las descargas van de una en una, desde la fila de cada gimnasio: el navegador bloquea varias a la vez. **Respaldos** en la tarjeta de un gimnasio sigue abriendo las copias de ese gimnasio solo. Guarda además una copia fuera del hosting.

Para recuperar una copia descargada, el superadministrador abre **Respaldos → Usar respaldo descargado** en la tarjeta del gimnasio y selecciona su archivo `.gympassbackup`. Importar verifica el archivo sin cambiar los datos actuales; restaurar exige escribir RESTAURAR y confirmar la contraseña del superadministrador. GymPASS crea una copia previa. Las cuentas de gimnasio y las aplicaciones locales no administran respaldos.

Cada gimnasio conserva por su cuenta las copias más nuevas y poda las que sobran al guardar una nueva. El número se cambia desde la columna **Guarda** de su fila, entre 3 y 60. Bajarlo no borra nada en el acto: la poda se aplica la próxima vez que ese gimnasio guarde una copia.

**Subir copia guardada** repone en el servidor un `.tar.gz` descargado antes. El servidor lo desempaqueta en una carpeta aparte y lo revisa entero —el hash de cada archivo contra el manifiesto, la integridad del registro central, que conserve un superadministrador activo y la base e identidad de cada gimnasio— sin tocar los datos vivos. Una copia subida así queda marcada y la limpieza diaria no se la lleva, aunque su fecha sea vieja: hay que borrarla a mano.

Para restaurar la plataforma, extrae el `.tar.gz` en un directorio nuevo y utiliza `scripts/platform-restore.ts`. Ese último paso no se puede hacer desde el panel: cambia la base que el propio servidor tiene abierta, así que exige el servidor parado y un directorio de datos nuevo y vacío, y el script lo comprueba. Los pasos están en el panel, en **Cómo reponer la plataforma con una copia**. Conserva las claves y fotos junto a las bases. No modifiques ni elimines migraciones publicadas ni reduzcas `schema_version`.

El servidor comprueba una copia completa al día: rehashea la más reciente archivo por archivo y deja el resultado en **Mantenimiento → Comprobación de copias**. Si no cuadra, manda el aviso por correo. La comprobación no corre al arrancar ni bloquea las operaciones del servidor, porque solo lee archivos que ya no cambian.

Desde el servidor 5.3.1, la plataforma crea una copia completa diaria y conserva 14. Ese calendario sustituye la creación diaria adicional de copias individuales de cada gimnasio. Las copias individuales existentes, manuales y previas a restauraciones se conservan. Los recursos que no cambiaron se pueden compartir mediante enlaces físicos entre respaldos inmutables; los archivos activos se mantienen independientes de esos respaldos. En sistemas sin soporte de enlaces físicos se copia el archivo.

Las descargas y la importación web admiten hasta 4 GiB y procesan los archivos por partes. El servidor reserva espacio para recibir y extraer la copia, conserva un margen libre y limpia temporales ante desconexiones o errores. Las subidas autorizadas tienen un plazo máximo de 30 minutos; el proxy del hosting puede imponer un límite menor. La descarga de un respaldo individual no ocupa la cola de la base activa del gimnasio. Crear una copia global todavía pausa las operaciones de gimnasios durante la captura coherente; los hashes y las copias pesadas se ejecutan en un trabajador separado y el servidor sigue atendiendo salud/autenticación.

La descarga central se entrega al gestor del navegador para guardarla en disco sin cargar un Blob completo en JavaScript. Se abre en otra pestaña para conservar el panel y mostrar un error legible si la sesión dejó de ser válida; el nombre lo proporciona el servidor.

Hay un cupo global para transferencias pesadas. Una respuesta 429 con `Retry-After: 5` pide reintentar; no borra los cambios offline ni crea cobros duplicados. El almacenamiento externo automático no está configurado por esta entrega: descarga una copia a otro equipo/cuenta, protégela y comprueba que puedes restaurarla. Los respaldos descargados siguen siendo archivos privados sin cifrado integral.

## Aplicaciones y trabajo sin conexión

Instala Android y Windows 5.3.0 desde las entregas oficiales. Actualiza Android sobre la instalación existente para conservar cuenta y pendientes. Se mantiene el paquete y la firma. La primera vinculación necesita Internet; la autorización sin conexión dura siete días desde la última sincronización.

En Windows, Configuración → Conexión permite utilizar servidor o copia local sincronizada. En Android, Gestión incluye una copia local para administradores y sincroniza automáticamente al reconectar; el lector conserva su copia autorizada para recepción. Consulta la [guía móvil sin conexión](MOVIL-SIN-CONEXION.md). Los conflictos se revisan antes de reemplazar datos locales. Windows sigue la política existente de distribución sin firma de código.

El instalador Windows 5.3.0 conserva Electron 45 y requiere Windows 10 o posterior, en equipos x64. La compatibilidad web con Chrome/Edge 109 no amplía los sistemas admitidos por ese instalador. [Electron retiró Windows 7, 8 y 8.1 desde su versión 23](https://www.electronjs.org/blog/windows-7-to-8-1-deprecation-notice).

## Recepción y caja

En **Configuración → Avisos y sonidos** activa **Reproducir avisos de entrada y salida** y selecciona **Audios de acceso permitido y denegado** para usar las grabaciones proporcionadas. Un escaneo válido anuncia «Acceso permitido», tanto de entrada como de salida, y un código ajeno o vencido anuncia «Acceso denegado»; Android los incluye para Recepción sin Internet. Puedes probar ambos antes de pulsar **Guardar cambios**. También siguen disponibles las diez voces de GymPASS y las voces del dispositivo, con velocidad entre 50 % y 300 % y lectura del nombre. Las grabaciones mantienen su velocidad original. Si un audio no se puede cargar, se usa el tono de confirmación.

Registra al socio con su WhatsApp, crea un plan y confirma el cobro. El primer pago crea su QR permanente de forma atómica; los reintentos no duplican el cobro. La fecha inicial del plan determina cuándo puede entrar. Comparte la credencial existente desde la ficha o comprobante. **Enviar por WhatsApp** abre el chat del socio con un enlace privado a su tarjeta (WhatsApp la muestra como vista previa). El enlace vence a los 7 días, se reemplaza al crear otro y deja de funcionar si se anula la credencial; las imágenes se guardan en la carpeta `shares` del gimnasio, que no entra en los respaldos.

No hace falta guardar al socio en la agenda: el chat se abre con su número internacional. Windows intenta abrir WhatsApp instalado y utiliza el navegador si el sistema no puede abrir la aplicación. Confirma el envío dentro de WhatsApp.

Después de activarla, la cámara de recepción sigue habilitada al navegar por las pantallas de gestión, elegir otro método de registro o cambiar de pestaña. Para detenerla, pulsa **Apagar cámara** o cierra la sesión. Si el sistema termina la captura, el lector intenta recuperarla al regresar. El navegador y el sistema operativo pueden suspender la captura o limitar las lecturas en segundo plano.

Un lector USB debe funcionar como teclado y terminar cada lectura con Enter. Un lector de red utiliza la clave de dispositivo y las rutas mostradas en Configuración → Lectores. Una respuesta HTTP 200 no basta para abrir: el conector debe exigir `allowed: true`.

El cierre automático se configura con la zona horaria del gimnasio. Las salidas recuperadas se identifican como estimadas. Los informes de accesos y horas permanecen operativos.

## Venta de sesión con un botón

En **Caja y planes → Productos**, crea el producto de la sesión con su precio y sin control de existencias. Después, en **Configuración → Vender sesión**, activa el botón, elige ese producto e indica cómo se cobra. Solo un administrador configura esta opción.

Inicio muestra entonces **Vender sesión** con el precio. Cada toque registra una venta sin socio, con la forma de pago elegida, y suma a la caja del día y a los informes de productos. No pide confirmación: un cobro equivocado se corrige anulando la venta en **Caja y planes → Ventas hechas**. El botón no aparece para las cuentas de consulta ni en una sesión de soporte de solo lectura.

La sesión se cobra como producto porque un plan necesita un socio. Si el producto elegido se desactiva o cambia de precio, el botón desaparece o se actualiza con el catálogo; la migración 029 guarda la elección y las copias de Android y Windows la reciben al sincronizar.

## Costos y ganancias de productos

En **Caja y planes → Productos**, registra el costo de compra por unidad y el precio de venta en BOB. El formulario muestra su diferencia como ganancia bruta por unidad y avisa si vendes por debajo del costo. El campo código/SKU ya no aparece; los códigos anteriores se conservan internamente.

En **Informes**, consulta los ingresos por productos, el costo de los productos vendidos y la ganancia bruta, también en CSV o al imprimir/guardar PDF. El costo se guarda al cobrar cada venta: editar el producto no recalcula las ventas anteriores. Las ventas anuladas se excluyen. Esta ganancia no incluye planes ni descuenta alquiler, sueldos u otros gastos del gimnasio.

Los productos y ventas anteriores sin costo muestran **Sin registrar**. Registrar un costo ahora sirve para las ventas nuevas; los reportes anteriores mantienen ese costo desconocido e indican las unidades pendientes y los importes parciales. Un costo cero indica expresamente que la unidad no tuvo costo.

La gestión sin conexión guarda los mismos costos e históricos. Actualiza las aplicaciones a 5.3.0 para usar estos campos; las versiones anteriores siguen sincronizando sus datos sin borrar los costos registrados en la web.

El servidor 5.3.1 mantiene ese mismo protocolo y funciona con los instaladores 5.3.0 publicados. Cuando no cambió la información, comprueba la revisión y renueva permisos sin recorrer todas las filas ni leer imágenes. Cuando hay cambios, envía la instantánea completa por flujo: esta entrega no introduce un protocolo nuevo de diferencias entre filas. Las descargas utilizan una lectura SQLite coherente sin impedir entradas y cobros simultáneos; se limita su duración para no retener el WAL indefinidamente.

## Voces del lector

En **Configuración → Sonidos y voces**, «Tipo de aviso» ofrece cuatro caminos:

- **Voz con nombre**: la voz en español del propio equipo anuncia la entrada, la salida o el acceso denegado y dice el nombre del socio. Es la unica que nombra a la persona, y depende de que el dispositivo traiga voces en español.
- **Voces grabadas del lector**: nueve voces (Lily, Matilda, Sofía y Vale; Brian, Daniel, Edgardo, Gerardo y Ramón) con tres frases cada una: «Entrada permitida», «Salida permitida» y «Acceso denegado». Suenan igual en cualquier equipo, no necesitan voces del sistema ni conexión, y no dicen el nombre.
- **Audios de acceso permitido y denegado**: las dos grabaciones propias de siempre, sin distinguir entrada de salida.
- **Beeps**: un tono para correcto y otro para denegado.

Los archivos viven en `public/sounds/lector`, uno por voz y frase (`daniel-entrada.mp3`, `daniel-salida.mp3`, `daniel-denegado.mp3`). Solo se descargan las tres frases de la voz elegida, no las veintisiete. Si falta un archivo suena el tono de confirmación de siempre en vez de quedarse en silencio.

La elección se guarda por dispositivo, igual que el resto de los avisos de acceso.

## Apariencia compartida

Tema, color de acento y densidad se configuran por gimnasio desde Apariencia. Los cambios de un administrador llegan a los otros dispositivos al sincronizar. Android y Windows reintentan la conexión cada diez segundos mientras se ejecutan. Consulta [Apariencia por gimnasio](APARIENCIA-POR-GIMNASIO.md).

Los respaldos se administran exclusivamente con una cuenta de superadministrador, desde el panel central y el botón Respaldos de cada gimnasio. No se ofrecen a las cuentas administradoras del gimnasio.
