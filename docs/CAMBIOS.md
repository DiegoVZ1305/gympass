# Cambios

# 6.6.0

### Avisos en ventana emergente

- Al enviar un aviso, el superadministrador elige **cómo se muestra**: solo en la campana, en una ventana emergente o en una ventana con botón de descarga. Los avisos anteriores siguen solo en la campana.
- Cada persona la ve hasta pulsar **Entendido**; con **Más tarde** vuelve al abrir GymPASS. No se abre sobre otra ventana ni con un campo a medio escribir, y se cierra sola si el aviso se retira.
- **Las aplicaciones de Windows y Android reciben los avisos.** Hasta 6.5.0 solo se veían en el navegador, porque la app calcula sus alertas en su propia copia. Llegan con la consulta que el equipo ya hace cada 30 segundos, también en local independiente si hay Internet, sin enviar nada más.

# 6.5.0

### El superadministrador decide desde su panel qué equipo trabaja en modo local

- **Gimnasios → Equipos** lista las computadoras y teléfonos vinculados, con su versión, su última conexión y su modo de trabajo. Desde ahí se pide a uno que pase a **local independiente** o que **vuelva al servidor**, sin escribir la clave de superadministrador en el equipo.
- El equipo recoge la orden al tener Internet, avisa un minuto en pantalla y se reinicia. Antes de aislarse envía lo pendiente; si no puede, el panel dice por qué y la orden sigue en espera. Se puede cancelar hasta que se aplica.
- Un equipo en local independiente pregunta cada 30 segundos, si hay Internet, solo si ya puede volver. Esa consulta lleva su vinculación, su modo y su versión; ningún dato del gimnasio.
- Si el equipo se apaga a mitad del cambio, lo termina al abrirse. Necesita GymPASS 6.5.0 en el servidor y en el equipo.

### Correcciones del modo local independiente

- **Volver desde el panel después de más de una semana aislado** ya no convierte lo registrado en un conflicto por copia vencida.
- En Windows, un equipo aislado puede volver también con la clave del superadministrador: antes el propio equipo rechazaba la petición.
- El menú **Conexión de GymPASS…** de Windows ya no saca a un equipo del modo local independiente, que dejaba el gimnasio bloqueado en el servidor.

# 6.4.0

### Corregir la fecha de inicio de un plan

- **Socios → Planes y cobros → Corregir fecha**, solo para administradores: sirve cuando el socio empezó antes y se anotó tarde, o al revés. Antes de guardar muestra hasta cuándo valdrá el plan y avisa si ya estaría vencido.
- El vencimiento se vuelve a calcular con la duración del plan. En los planes por sesiones, la fecha límite se mueve los mismos días y se puede cambiar.
- El cobro sigue en su día y la caja no cambia. El cambio queda en la actividad del gimnasio.
- No deja cruzar dos planes del mismo socio, dejar fuera una entrada ya registrada con ese plan ni alejarse más de un año del día del cobro.

### El menú lateral en horizontal

- Tabletas y teléfonos apaisados usan el mismo menú de la página: **fijo o contraído**, con «Contraer menú». Recuerda la elección y el contenido ocupa el resto. Sustituye a la barra estrecha de 6.3.1.

# 6.3.1

### La aplicación Android en horizontal

- **Los desplegables se abren junto a su campo.** Android dibujaba el suyo arriba, a todo el ancho y en negro. La app usa ahora una lista propia con los colores del gimnasio (`src/android-shell.ts`); en el navegador sigue el del sistema.
- **Vuelven las pestañas de Socios, Caja y Reportes** en tabletas apaisadas: se ocultaban como si el menú completo estuviera a la vista.
- Las tabletas usan siempre el menú lateral estrecho, así que abrir el teclado ya no cambia la forma de la pantalla.
- Credenciales QR muestra todos sus botones sin deslizar de lado, igual que Socios.
- En teléfonos apaisados, las ventanas aprovechan el alto y dejan sus botones a la vista. «Más» ya no se marca a la vez que Reportes o Ajustes.
- El botón Atrás cierra la lista, la ventana o el menú abierto antes de cambiar de página.

# 6.3.0

### La aplicación Android se actualiza sola, sin recargar

- **Canal WebSocket para los dispositivos vinculados** (`/api/gyms/:id/sync/realtime`): el teléfono entra con la clave de su vinculación y descarga la copia solo cuando el servidor avisa que algo cambió. Antes la interfaz pedía todo cada diez segundos y contaba los pendientes cada tres. Sin canal, vuelve sola a consultar cada diez segundos.
- **Las listas ya no se vacían al actualizarse**, tampoco en la web: Socios, Planes por vencer, Ventas, Visitas, Movimientos y los planes de la ficha cambian los datos en su sitio.
- Se quitó la barra inferior de sincronización de Android. El estado sigue en la cabecera y en Configuración → Conexión del gimnasio.
- **Lista de socios en tabletas**: las acciones van debajo de los datos de cada socio, a todo lo ancho, sin deslizar de lado.

### Días de ingreso por plan y socios activos de cada plan

- **Cada plan elige qué días de la semana deja entrar**: lunes, miércoles y viernes; lunes, martes y jueves; o cualquier otra combinación. Se marca en Caja y planes → Planes, y sirve para planes por días, meses o sesiones. Los planes que ya existían siguen entrando todos los días.
- En un día que no toca, el lector rechaza la entrada con «Su plan no incluye el día de hoy» y muestra los días que sí. No gasta sesiones, y la salida se permite siempre.
- La compra guarda los días con los que se vendió: cambiar el plan solo afecta a las próximas ventas.
- **Reportes de caja → Socios activos por plan**: cuántos socios tiene hoy cada plan y, al abrirlo, quiénes son, hasta cuándo y con cuántas sesiones. Se descarga en CSV.
- Las aplicaciones de escritorio y Android anteriores siguen sincronizando, pero no aplican los días sin conexión hasta que se actualicen.

### Credenciales con la marca del gimnasio

- **El nombre del gimnasio encabeza la credencial**, en grande, donde antes iba el logotipo de GymPASS con el nombre en letra pequeña debajo. Un nombre largo se reparte en dos líneas algo menores en vez de recortarse.
- **GymPASS baja al pie**, centrado y pequeño, dentro de una pastilla del color de la franja. El logotipo es blanco, así que la pastilla es lo que lo deja legible sobre cualquier fondo, incluido el blanco.
- **Orientación vertical u horizontal**: la vertical es la tarjeta de socio de siempre; la horizontal es un carnet apaisado con los datos a la izquierda y el QR a la derecha. La hoja de impresión se adapta: dos por fila en vertical, una por fila en horizontal.
- **Fondo de la tarjeta a elegir**, con ocho colores y uno libre. Los datos cambian solos a tinta clara u oscura según el fondo, para que un fondo negro no deje la credencial ilegible. El QR conserva siempre su recuadro blanco, que es lo que necesita el lector.
- Todo se configura en Ajustes → Apariencia, con la tarjeta de ejemplo cambiando a la vez que los controles.
### El panel central, en columna

- Doce secciones no caben en una fila de pestañas: la barra acababa desplazándose en horizontal con la mitad fuera de la vista. Ahora viven en una columna a la izquierda, agrupadas en General, Publicación, Acceso y Sistema, con el nombre completo a la vista y sitio para las que vengan.
- En pantalla angosta la columna pasa arriba y las secciones se reparten en varias filas. En ningún tamaño hay que deslizar de lado.
- La cabecera se queda fija al bajar y la columna se ancla debajo. El título de cada sección vuelve a compartir fila con sus botones, en vez de dejar el de actualizar solo en una línea.

### Apariencia del panel

- Sección **Apariencia**: el superadministrador elige el color de acento y el modo claro u oscuro de su propio panel. Se guarda en su navegador y no toca la apariencia de ningún gimnasio, que se sigue configurando dentro del gimnasio.
- Los textos de esa pantalla ya no hablan «del gimnasio» cuando se usan en el panel central.

### Respaldos de todos los gimnasios

- Sección **Respaldos**: todas las copias guardadas en el servidor en una sola lista, de la más reciente a la más antigua, con el gimnasio, el tipo, el tamaño y la versión. Antes había que abrir gimnasio por gimnasio para saber a quién le faltaba una copia.
- Crear, descargar, importar, restaurar y **borrar** una copia desde la misma pantalla; borrar es nuevo, porque hasta ahora las copias viejas solo se podían quitar entrando al servidor.
- Avisa de los gimnasios que no tienen ninguna copia. Un gimnasio archivado o suspendido conserva las suyas: se pueden descargar y borrar —que es justo donde el disco se queda ocupado sin uso—, pero hay que reactivarlo para restaurar o importar.

### Actividad con filtros y CSV

- El registro de la plataforma se filtra por gimnasio, cuenta, tipo de operación y rango de fechas, y se elige cuántas filas traer. Antes eran doscientas líneas seguidas sin forma de buscar.
- «Descargar CSV» baja exactamente lo que está a la vista, con fecha, cuenta, gimnasio y la clave técnica de cada acción, y se abre en Excel con los acentos bien.

### La barra contraída muestra todas las secciones

- En pantallas anchas pero bajas (una de 1920x1080 con la ampliación de Windows deja menos de 700 px) la barra lateral se repliega en un riel de 68 px. Ese riel enseñaba solo cuatro secciones y escondía el resto detrás de «Más»: Configuración, y Reportes para el administrador, solo aparecían al abrir el menú entero.
- Ahora el riel lista todas las secciones del rol, con su icono y su nombre. «Más» sigue al final, que es desde donde se abre el menú completo con las subpáginas, la cuenta y el cierre de sesión.
- En el teléfono la barra de abajo no tiene ancho para tantas, así que mantiene las cuatro primeras y el resto siguen en «Más», que ahora se resalta cuando la sección abierta es una de las que no caben.

### Cajero y consultor solo ven sus propios ajustes

- Configuración le mostraba al cajero y al consultor «Datos del gimnasio» y «Conexión» en solo lectura: apartados que no podían cambiar y que llenaban la pantalla sin llevar a ninguna parte. Ahora son del administrador.
- A esos roles les queda únicamente «Tu cuenta»: apariencia, avisos y sonidos, y su contraseña. Los títulos de grupo sin ningún apartado dentro ya no se dibujan, y el subtítulo de la pantalla dice lo que de verdad hay dentro.

### El inicio de sesión entra entero en pantallas Full HD

- En una pantalla de 1920x1080 con la ampliación de Windows al 137,5 % el navegador deja 632 px de alto reales, y la tarjeta de acceso pedía 767: el aviso legal y las descargas quedaban fuera y había que desplazar. Ahora ocupa 572 px y entra completa, también con un mensaje de error encima.
- Las dos descargas (Android y Windows) van una al lado de la otra en vez de apiladas, que era la mitad del exceso.
- En pantallas de menos de 920 px de alto se recorta lo que no es contenido: el escudo decorativo, los aires entre campos, el alto de los botones y la frase de presentación de las descargas, que repetía el título. En pantallas altas la pantalla se ve como siempre.
- En vertical (1080x1920) nunca hubo desplazamiento y sigue sin haberlo.

### Olvidé mi contraseña, desde el propio inicio de sesión

- La pantalla de entrada al panel central tiene **«Olvidé mi contraseña»**: se escribe el correo de la cuenta y el servidor envía el enlace de recuperación a ese correo. Antes había que pedírselo al superadministrador, que lo generaba a mano y lo pasaba por otro medio.
- El enlace es el mismo de siempre: sirve una sola vez, vence a las 24 horas, invalida el anterior y cierra las sesiones abiertas de esa cuenta al usarse.
- La respuesta es idéntica exista o no la cuenta, así que la pantalla no delata qué correos están registrados. Cinco peticiones por cuenta y veinte por visitante cada hora: nadie puede llenar un buzón ajeno.
- El dominio del enlace sale de `PUBLIC_ORIGIN`, nunca de la cabecera que manda quien llama. Si el servidor no tiene correo configurado (`GYMPASS_SMTP_USER` y `GYMPASS_SMTP_PASSWORD`), lo dice en vez de dar por enviado un mensaje que nadie recibió, y el enlace se sigue pidiendo al superadministrador.
- El correo saliente del formulario de contacto y el de la recuperación comparten un solo transporte.

### Enlace de recuperación desde el panel

- Cada cuenta central tiene un botón que genera su enlace de recuperación y lo deja listo para copiar. El servidor ya lo hacía; faltaba la forma de pedirlo sin entrar a la base.
### Sonidos y voces desde el superadministrador

- Sección **Sonidos**: sube voces nuevas para el lector sin recompilar. Cada voz lleva su nombre, si es de mujer o de hombre, y sus audios de entrada, salida y acceso denegado. El de salida es opcional: sin él, la salida se anuncia con el aviso de entrada, que es lo que hace falta en una puerta de una sola vía.
- Las voces subidas aparecen en «Avisos de acceso» de cada gimnasio junto a las nueve que vienen con la aplicación. Se puede marcar una como predeterminada: es la que toma un equipo recién instalado mientras nadie elija otra cosa.
- Los beeps y las dos grabaciones genéricas también se pueden reemplazar, y restaurar el original es un botón. No hay que tocar `public/sounds` ni volver a compilar.
- Los audios viven en el directorio de datos, fuera de `dist/`, así que un despliegue no los borra, y la ficha va en la base central, así que entra en la copia de seguridad. Se comprueba el contenido del archivo, no su extensión: un ejecutable renombrado a `.mp3` se rechaza antes de publicarse.
- El lector pregunta una sola vez qué hay subido. La copia de escritorio no puede salir a otro dominio, así que su propio servidor trae los audios del central y los sirve como propios, guardados en memoria: se siguen oyendo aunque se corte la conexión. En modo local independiente, y en la copia del teléfono, se usan las voces del código en vez de quedarse mudo.

### Resumen de la plataforma

- Sección **Resumen**: gimnasios por estado, socios en total, accesos de la semana, lo cobrado y lo pendiente del mes, sesiones abiertas y cuentas centrales, en una sola pantalla.
- «Lo que pide atención» junta los pendientes que antes había que ir a buscar sección por sección: términos sin aceptar, mensualidades sin fijar, gimnasios en uso exclusivo, bases que no se pudieron leer, instaladores sin publicar y copias que faltan. Cada línea lleva al sitio donde se arregla.
- «Gimnasios sin movimiento» lista los que están en servicio pero llevan catorce días sin registrar un acceso: suele ser un lector apagado.

### Cuentas centrales y sesiones

- Sección **Cuentas**: todas las cuentas que pueden iniciar sesión, con los gimnasios a los que entra cada una. Antes solo se veían gimnasio por gimnasio, y un superadministrador no salía en ninguna lista.
- Se crean cuentas, se desactivan y se nombra o se quita el superadministrador. Nadie se desactiva ni se degrada a sí mismo, y la plataforma nunca se queda sin un superadministrador activo que pueda entrar.
- Desactivar una cuenta o cambiarle la contraseña cierra en el acto las sesiones que tuviera abiertas.
- Sección **Sesiones**: qué equipos están dentro ahora mismo —panel, celular, lector en modo recepción y soporte—, desde cuándo y hasta cuándo, con la opción de cerrar una. La propia no: para eso está «Cerrar sesión».

### Salud del servidor

- Dentro de Mantenimiento: disco libre y ocupado, memoria, tiempo encendido, pantallas conectadas y qué ocupa el directorio de datos, desglosado entre bases de gimnasios, copias, instaladores y audios.
- Las bases se listan de mayor a menor tamaño. Conviene mirarlo antes de subir un instalador o lanzar una copia, que es justo cuando el disco se queda corto.
# 6.0.0

### Las descargas salen del propio dominio

- Los botones de descarga apuntaban a GitHub. Ahora los entrega `gympass.site/descargas/`, por partes y admitiendo reanudar una descarga cortada, que es lo que hace falta para 147 MB por una conexión de celular.
- Los instaladores viajaban por Git LFS, cuyo plan gratuito da 1 GB de tráfico al mes: cada descarga de un cliente lo gastaba y, al agotarse, GitHub cortaba el enlace. Esta entrega ya no publica los binarios en el repositorio.
- La página dejó de llevar la versión escrita dentro. Pregunta al servidor qué instaladores hay publicados y ofrece el más nuevo de cada sistema. Si uno no está subido, su botón no aparece en vez de enlazar a un error.
- La página informativa tiene su propio apartado de descargas, que se llena igual desde el servidor.

### El superadministrador publica los instaladores

- Sección **Instaladores**: sube el `.apk` y el `.exe` con barra de avance, prueba la descarga y borra las versiones viejas. Ya no hace falta entrar al servidor por SFTP.
- El directorio vive fuera del código, así que un despliegue no lo borra, y la primera subida lo crea sin preparar nada en el panel del hosting.
- Solo se aceptan los nombres que produce la compilación, validados antes de escribir en el disco. El archivo llega a un temporal y se mueve al final: quien descargue durante la subida recibe la versión anterior completa, nunca una a medias.
- Solo el superadministrador publica o borra, la sesión se vuelve a comprobar al terminar la subida, y cada operación queda en el registro de actividad.

### Panel central por secciones

- El panel crecía agregando un botón más a la misma fila; ya eran siete y no cabían en un teléfono. Ahora son seis secciones: Gimnasios, Socios, Mensualidades, Instaladores, Avisos y Mantenimiento.
- La fila de arriba solo lleva la acción principal de la sección abierta. Avisos y Actividad dejan de ser ventanas emergentes.
- Una cuenta que no es superadministrador no ve secciones: entra directamente a elegir su gimnasio.

### Inicio y menú lateral

- Inicio y el menú lateral rediseñados, con desplegables en el menú.
- El cajero puede registrar socios.

### Voces grabadas para el lector

- Nueve voces nuevas en Configuración → Sonidos y voces: Lily, Matilda, Sofía y Vale; Brian, Daniel, Edgardo, Gerardo y Ramón. Cada una dice «Entrada permitida», «Salida permitida» y «Acceso denegado».
- A diferencia de la voz del dispositivo, suenan igual en cualquier equipo, no dependen de que el sistema traiga voces en español ni de la conexión, y distinguen la salida de la entrada, cosa que las dos grabaciones anteriores no hacían. No dicen el nombre del socio.
- Solo se descargan las tres frases de la voz elegida. Si faltara un archivo, suena el tono de confirmación de siempre en lugar de quedarse en silencio.

### Página informativa y buscadores

- La aplicación pasa a `noindex`: es una pantalla de ingreso sin contenido propio y competía con la página informativa por las mismas búsquedas.
- `robots.txt` deja fuera `/descargas/`, para que el rastreo no se gaste bajando instaladores de 147 MB.
- Verificación de Search Console publicada, y el sitemap y la versión en los datos estructurados al día.

### Mantenimiento del servidor

- Cada despliegue guardaba una copia del código anterior y nada las borraba nunca. Ahora conserva solo las dos últimas.

### Entrega

- Android usa código 6000, conserva el paquete y la firma existentes e incluye la interfaz web 6.0.0.
- Windows x64 usa Electron 45.0.0; no incluye firma de código de Windows.
- No se publica portable Windows en esta entrega.

Descargas: `GymPASS-Android-6.0.0.apk` y `GymPASS-Setup-6.0.0.exe`, publicados desde el superadministrador. Huellas en `GymPASS-6.0.0-SHA256.txt`.

# 5.9.9

- **Un dispositivo en «Local independiente» se queda el gimnasio para él solo.** Mientras lo
  tenga, nadie más entra: ni la página, ni el lector automático, ni otra computadora o teléfono
  con su copia. Quien lo intente ve qué dispositivo lo tiene y desde cuándo.
- El uso exclusivo se toma y se suelta en el único momento en que ese cambio de modo habla con
  el servidor: al gastar el permiso del superadministrador. Devolver ese dispositivo a «Servidor
  y copia automática» libera el gimnasio para todos.
- Si el dispositivo se perdió, se rompió o se reinstaló y ya no va a devolverlo, el
  superadministrador lo libera desde la ficha del gimnasio en la plataforma. Es la única salida,
  y avisa de lo que implica: lo que ese dispositivo guardó mientras estuvo aislado se queda en
  él y no se sincroniza solo.
- El permiso sale atado al gimnasio desde que lo pide la copia, así que no puede bloquear un
  gimnasio ajeno, y un segundo dispositivo no puede aislarse sobre uno que ya está en uso.
- De paso: en la computadora el permiso se gasta al confirmar el cambio, no al abrir el aviso.
  Antes, cancelar también lo consumía.
- Web, Android y Windows actualizados a 5.9.9. Android usa código 5990; se publican APK e
  instalador Windows, sin portable.

# 5.9.8

- **Un teléfono en «Local independiente» ya puede dar de alta a su personal.** Antes contestaba
  «Crea el personal en la computadora del gimnasio», porque Expo no trae scrypt y el teléfono no
  podía cifrar la contraseña como el servidor. Ahora lleva su propio scrypt con los mismos
  parámetros (`src/password-hash.ts`), comprobado byte a byte contra `node:crypto`: el alta se
  guarda en la copia, se ve en la lista al momento y viaja en el lote si el teléfono vuelve al
  modo con servidor, donde la plataforma la valida igual que a cualquier otra.
- Con conexión el alta la sigue haciendo el servidor, para que un correo que ya tiene cuenta se
  rechace en el momento en vez de volver como conflicto de sincronización un rato después.
- Queda un límite: iniciar sesión en el teléfono necesita el servidor, así que la persona recién
  creada entra desde la web o la computadora, no desde un teléfono aislado.
- Web, Android y Windows actualizados a 5.9.8. Android usa código 5980; se publican APK e
  instalador Windows, sin portable.

# 5.9.7

- **El logo se puede cambiar desde el teléfono.** El panel sube el logo a `branding/logo`, igual
  que al servidor, pero la copia del teléfono solo reconocía `branding` a secas: respondía
  «Operación no disponible en la copia local» y el gimnasio se quedaba con el logo anterior.
  Ahora acepta la misma ruta, guarda la imagen en la copia y la sube en el siguiente envío.
- **Una copia sincronizada vuelve a dar de alta a su personal.** 5.9.5 abrió el camino de vuelta
  —el personal viaja en el lote y la plataforma lo aplica con las mismas validaciones que la
  web—, pero el servidor de la copia seguía rechazando el alta con «Administra personal y
  permisos centrales desde la plataforma». Solo funcionaba en «Local independiente». Ahora el
  alta se guarda en la copia y viaja en el lote; la plataforma sigue siendo la dueña de las
  identidades y la rechaza si el correo ya tiene cuenta.
- Web, Android y Windows actualizados a 5.9.7. Android usa código 5970; se publican APK e
  instalador Windows, sin portable.

# 5.9.6

- **El teléfono ya no se queda colgado al crear personal.** El alta llamaba a la sincronización
  desde dentro de la cola que esa misma sincronización necesita, así que se esperaba a sí misma.
  La petición moría con «Solicitud cancelada» y, peor, la cola quedaba tomada para siempre: por eso
  después tampoco se actualizaba el personal ni se podía cambiar de modo de trabajo. Los tres
  síntomas eran el mismo fallo, introducido en 5.9.5.
- El inicio de sesión de la aplicación móvil usa la misma presentación que la página: el titular
  «Tu gimnasio. Cada visita cuenta.», su texto de apoyo y las etiquetas de credenciales QR y tiempo
  en el gimnasio, apilados como la web en pantalla estrecha.
- Las pruebas del móvil vuelven a ejecutarse enteras: 5.9.5 añadió una dependencia que sus bancos
  de prueba no declaraban y dejó tres sin correr, que es como el fallo anterior llegó a publicarse.
- Web, Android y Windows actualizados a 5.9.6. Android usa código 5960; se publican APK e
  instalador Windows, sin portable.

# 5.9.5

- **El personal completo llega a las copias.** En la nube las cuentas viven en la plataforma, pero
  el escritorio y el móvil leen la tabla del propio gimnasio, que hasta ahora solo recibía la cuenta
  que había vinculado el equipo: un gimnasio con dos personas mostraba una sola. Ahora el personal
  se vuelca en la copia antes de enviarla, viaja con su contraseña para poder entrar sin Internet, y
  cualquier alta o baja invalida la copia para que el equipo la descargue.
- **Se puede crear personal desde el móvil y desde el escritorio.** El escritorio lo crea en su
  propia base y lo sube en el siguiente envío. El teléfono no puede cifrar la contraseña como el
  servidor (usa scrypt, que no existe en Expo), así que pide al servidor que la cree y acto seguido
  se baja la copia; por eso el alta desde el teléfono necesita conexión.
- La plataforma sigue siendo la dueña de las identidades: un alta hecha desde una copia se rechaza
  si el correo ya tiene cuenta, si la cuenta pertenece a varios gimnasios, si no la hace un
  administrador o si dejaría al gimnasio sin ningún administrador activo.
- Se revierte el bloqueo de 5.9.4, que había dejado la pantalla de **Personal** de solo lectura en
  la copia del teléfono.
- Web, Android y Windows actualizados a 5.9.5. Android usa código 5950; se publican APK e
  instalador Windows, sin portable.

# 5.9.4

- **Personal desde el modo local.** Una copia «Local independiente» ya crea y edita su propio
  personal sin conexión. El personal nunca viajó al servidor central (`members` no está entre las
  tablas que se replican), pero la copia lo bloqueaba igual y respondía «Administra personal y
  permisos centrales desde la plataforma con conexión». Lo que sí se replica —períodos, calendario
  y red— sigue siendo de la plataforma.
- Un conflicto de sincronización antiguo ya no bloquea guardar el logo ni crear personal cuando la
  copia no sincroniza, porque en ese modo no hay nada que conciliar.
- En ese modo el equipo rechaza cualquier operación hacia el servidor central, no solo la
  sincronización automática.
- Configuración → Personal usa la copia local en las copias vinculadas, en lugar de pedir la
  plataforma central.
- En la copia propia del teléfono, **Personal** pasa a ser de solo lectura y dice dónde se
  administra: esa base se valida contra la única cuenta emparejada, así que una cuenta creada ahí
  no podría iniciar sesión en ninguna parte. Antes ofrecía un botón «Nuevo personal» que fallaba.
- La aplicación Android informaba la versión 5.5.3 por estar escrita a mano; ahora la toma de su
  propio manifiesto.
- **Página de información en el teléfono:** la navegación se pliega en un menú y la cabecera vuelve
  a medir una sola fila (64 px en vez de 137). Las secciones que se quedan pegadas al desplazar
  —el recorrido y los tres pasos— cuelgan de esa medida, así que recuperan la pantalla que la barra
  de tres líneas les quitaba. **Iniciar sesión** entra en el menú, donde antes no aparecía en el
  teléfono. El menú se cierra al elegir un destino, con Escape y al tocar fuera.
- Web, Android y Windows actualizados a 5.9.4. Android usa código 5940; se publican APK e
  instalador Windows, sin portable, así que los equipos ya instalados sí reciben el arreglo del
  modo local al actualizarse.

# 5.9.0

- Interfaz renovada y más simple: desaparecen los recuadros anidados, se incorporan iconos nuevos, el logo permanece visible y el menú lateral se contrae. Las acciones irreversibles se confirman manteniendo presionado.
- **Ventas hechas** muestra el detalle de lo vendido en cada operación y el alta de socios pide solo los datos necesarios; el resto queda en **Editar ficha**.
- **Apariencia** permite cambiar entre modo claro y oscuro con un interruptor.
- El panel de la plataforma incorpora **Cambiar contraseña**, el total de socios registrados por sede y el estado del ticket de términos de cada gimnasio.
- Los gimnasios que aún no aceptaron los términos reciben el aviso antes de entrar; el superadministrador puede consultar el ticket completo y su historial.
- **Actividad de la plataforma** y **Configuración → Registro de cambios** muestran qué ocurrió con lenguaje corriente y el dato relevante de cada acción.
- La página de información adopta el acento verde mate, destaca el plan anual como **Más vendido**, reorganiza las redes y elimina el testimonio no verificable.
- La interfaz móvil y la portada se adaptan a pantallas estrechas: las pestañas se pueden desplazar, los avisos ocupan el ancho disponible y las escenas de la portada dejan leer todo su contenido.
- Web, Android y Windows actualizados a 5.9.0. Android usa código 5900; se publican APK e instalador Windows, sin portable.

# 5.8.0

- Los reportes de **Caja y planes** se desglosan: cada mes, semana, día o año con ventas se abre y muestra cuánto vino de planes, cuánto de productos y con qué se pagó. El mismo desglose va en el CSV y en el documento para imprimir.
- **Socios** indica cuántos socios hay registrados ahora mismo, al margen del buscador y de los filtros.
- Un escaneo hecho sin servidor se reenvía solo: la cola reintenta a los pocos segundos, se acelera cuando vuelve la red o la ventana recupera el foco, y la pantalla se actualiza sin pulsar nada.
- El soporte por WhatsApp lista a Técnico 1 y Técnico 2.
- Configuración → Conexión ya no muestra «Equipos vinculados»; los cambios en conflicto se revisan en su propio aviso.
- En el teléfono en vertical, la barra inferior deja cada sección en una sola línea. En Caja y planes, las fechas y los botones de exportación quedan a la misma altura.
- Web, Android y Windows actualizados a 5.8.0. Android usa código 5800; se publican APK e instalador Windows, sin portable.

## Sin publicar

- Interfaz renovada, más simple: sin recuadros dentro de recuadros, iconos nuevos, logo siempre visible y menú que se contrae desde el lateral. Las acciones irreversibles se confirman manteniendo presionado.
- **Ventas hechas** muestra qué se vendió en cada venta.
- El registro de socio pide solo lo necesario; los demás datos se completan en **Editar ficha**.
- **Apariencia** cambia entre modo claro y oscuro con un interruptor.
- El panel de la plataforma incluye **Cambiar contraseña** en su cabecera: pide la contraseña actual, la nueva dos veces y, al guardarla, cierra todas las sesiones abiertas, también la propia. Antes solo se podía cambiar desde dentro de un gimnasio.
- **Socios**, en el panel del superadministrador, abre el total de socios registrados en toda la plataforma y una barra por sede, de la que más tiene a la que menos. Cada fila lleva escrito su número y su porcentaje, y las sedes que sobran se agrupan en «Otras sedes». Las bases que no pudieron leerse se cuentan aparte y no suman.
- Un gimnasio que todavía no firmó sus términos recibe la ventana al entrar: su administrador no usa la plataforma hasta aceptarlos, y las cuentas que no pueden firmar ven un aviso para pedírselo a quien sí puede. La ventana vuelve a aparecer si cambia la versión del texto.

- Una venta con plan solo puede anularse dentro de los **2 días siguientes a su fecha**. Pasado el plazo, Caja ya no ofrece anular y explica hasta cuándo se podía; la devolución se registra como otro movimiento. Las ventas de solo productos siguen sin plazo y la regla anterior se mantiene: tampoco se anula un plan que ya empezó o consumió una sesión. La migración 030 aplica el plazo también en gimnasios que ya operan.
- Cada gimnasio nace con su **ticket de términos**: el texto de la fase beta queda pendiente de aceptar y su administrador lo firma una vez desde el panel, antes de entrar. El superadministrador ve en cada tarjeta si está pendiente o quién lo aceptó y cuándo, y puede abrir el ticket completo.
- **Actividad de la plataforma** y **Configuración → Registro de cambios** cuentan cada línea con palabras corrientes en lugar de la clave interna: «Se cobró una venta», «Se actualizó un producto», «Se dio de baja a una persona». La columna pasa a llamarse **Qué pasó** y debajo aparece el dato que aporta algo (el mes del cierre, el documento bloqueado).
- Página de información: acento verde mate en vez del fosforescente, el plan anual se marca como **Más vendido**, las redes pasan a una fila de botones cuadrados sobre el copyright y se retiró el testimonio con nombre y cifra que no correspondían a ningún gimnasio real.
- Venta de sesión con un botón en Inicio: **Configuración → Vender sesión** elige el producto del catálogo que se cobra y cómo se paga. Cada toque registra una venta sin elegir socio y suma a la caja y a los informes. El botón solo aparece mientras ese producto siga activo y para cuentas que pueden cobrar.
- La migración 029 añade la elección a la configuración del gimnasio, sin activar nada en los gimnasios que ya operan. Las copias sincronizadas anteriores reciben las columnas nuevas al actualizarse.

# 5.7.0

- Web, Android y Windows actualizados a 5.7.0. Android usa código 5700; se publican APK e instalador Windows, sin portable.

# 5.5.4

- La conexión de escritorio conserva el modo local al reiniciar y la interfaz incluida en Android y Windows transmite esa elección explícitamente.
- Android usa código 5540; se publican APK, instalador y portable Windows.

## 5.5.3

- Selector de código de país en el WhatsApp del socio, con Bolivia (+591) por defecto.
- Incluye las correcciones 5.5.2 de renovaciones, personal local, descarga de credenciales y botones en pantallas estrechas.
- APK Android, instalador y portable Windows 5.5.3; página de descargas actualizada. Android conserva paquete y firma y utiliza código 5530.

## 5.5.1

- Botón de WhatsApp junto a la campana, con Diego Vargas (+591 62629717) y Mateo Bazoberry (+591 76738942). El mensaje preparado incluye la versión y permite describir el problema antes de enviarlo.
- Cierre diario de todas las presencias pendientes a las 23:59 en la zona horaria del gimnasio, activado también en gimnasios existentes mediante la migración 028. Las salidas reales se conservan y las automáticas se identifican como estimadas; no consumen sesiones.
- Mantenimiento periódico en servidor, Windows y copia Android. Si el equipo estaba apagado, recupera las salidas pendientes con la hora del cierre correspondiente al volver. Android guarda las salidas sin Internet con autorización vigente y las sincroniza al reconectar.
- Web, instalador y portable Windows y APK Android en 5.5.1. Android conserva paquete y firma y usa el código 5510. Se conservan los recursos web de 5.5.0 para pestañas abiertas.

## 5.5.0

- Los planes por sesiones incluyen cantidad de sesiones y plazo para completarlas, en meses o días. El catálogo y los selectores muestran ambos datos; al vender se propone automáticamente la fecha límite según el inicio y el plazo del plan.
- La migración 027 asigna un mes como plazo inicial a los planes existentes. Las membresías ya cobradas conservan su fecha. Las ediciones de clientes anteriores no borran el plazo de la nube; Android y Windows actualizados lo conservan y calculan sin conexión.
- Avisos reducidos a tres opciones: una voz con nombre, las grabaciones «Acceso permitido / Acceso denegado» y dos beeps distintos para resultado correcto o rechazado. Las preferencias de voces anteriores pasan a la única voz del dispositivo. Se elimina la descarga y generación de modelos en los avisos.
- Caja deja de repartir productos y planes dentro de una altura fija: el catálogo crece con sus tarjetas y se recorre con la página. En escritorio se amplía el catálogo y el cobro permanece a la vista mientras se desplaza.
- Web, instalador y portable Windows y APK Android en 5.5.0. Android conserva paquete y firma y usa el código 5500.

## 5.4.0

- Registro y edición de socios sin foto. Las listas y resultados de acceso usan iniciales; las fotos anteriores se conservan en los datos sin mostrarlas.
- Fecha límite obligatoria al cobrar un paquete de sesiones, desde el alta, la ficha o Caja. Se propone un mes y se permite elegir otro último día incluido. La entrada exige sesiones disponibles y fecha vigente; una salida pendiente sigue permitida.
- Los paquetes vencidos permiten comprar otro plan aunque conserven sesiones. La migración 026 y la actualización de las copias Android aplican la misma regla sin borrar cobros ni accesos. Los paquetes históricos sin fecha conservan las condiciones con las que se vendieron.
- La credencial muestra el nombre del plan vigente al generarla, descargarla, imprimirla o compartirla. El QR sigue siendo permanente. Una imagen ya enviada conserva el plan impreso: al cambiarlo, descarga o comparte de nuevo la tarjeta.
- Las voces anuncian «Acceso denegado» y el nombre. La selección automática prioriza voces locales; si el generador de GymPASS tarda más de 250 ms, usa la voz del dispositivo y conserva la generación en caché para otra lectura. La pantalla permite probar el rechazo con nombre.
- Android incorpora la voz nativa del teléfono para los avisos con nombre en su vista de gestión. Necesita una voz española instalada en el sistema; las grabaciones siguen disponibles sin síntesis.
- Web, Android y Windows en 5.4.0, con instalador, portable y APK; Android conserva paquete y certificado y usa código 5400.

## 5.3.2

- El panel del superadministrador muestra **Socios registrados** en cada tarjeta de gimnasio, también en las vistas de archivados y dados de baja. El total se consulta al abrir o actualizar la lista.
- Cuenta socios activos, inactivos y con plan vencido; excluye personal y socios eliminados. Distingue un gimnasio sin socios (0) de una base no disponible.
- Consulta agregada de solo lectura en un trabajador separado, sin cargar fichas ni abrir contextos de operación de todos los gimnasios. Los refrescos simultáneos comparten la consulta y solo se ejecuta un trabajador de conteo por proceso.
- El servidor exige superadministrador antes y después de la consulta; las cuentas normales no consultan ni muestran estos totales. Se comprueba la identidad de la base de cada gimnasio.
- Actualización de web y servidor compatible con los instaladores Android/Windows 5.3.0. Se conserva la web 5.3.1 para las pestañas abiertas.

## 5.3.1

- El servidor comprueba una revisión persistente antes de cargar tablas o imágenes: los sondeos sin cambios renuevan la autorización sin reconstruir la copia completa.
- Las respuestas de sincronización se generan por partes, con compresión por flujo y memoria acotada. Una transacción de lectura y recursos fijados conservan una instantánea coherente sin retener la cola de recepción durante la descarga.
- Los lectores móviles seleccionan el historial limitado desde SQL. La validación de lotes entrantes consulta el esquema sin cargar todas las filas.
- Respaldos descargables y archivos importados de hasta 4 GiB por flujo; verificación, extracción y copias de gimnasios fuera del hilo HTTP. Se comprueba espacio disponible durante la recepción y se conservan controles de identidad, hashes y contraseña de restauración.
- La plataforma mantiene un único calendario diario de copias completas, con retención de 14. Conserva las copias individuales anteriores y las manuales; los recursos iguales entre copias nuevas reutilizan almacenamiento mediante enlaces físicos cuando el sistema lo admite.
- Una transferencia pesada activa por proceso y espera breve acotada; las demás reciben 429 con reintento. Se conservan los pendientes offline y el protocolo de Android/Windows 5.3.0 y anteriores compatibles. Esta entrega actualiza web/servidor; los instaladores publicados siguen en 5.3.0.
- Pruebas específicas para revisión sin lecturas completas, revocación, transferencia lenta concurrente, historial móvil, respaldo superior a 256 MiB e importación con identidad validada. Véase la [verificación de 5.3.1](VERIFICACION-5.3.1.md).

## 5.3.0

- Productos con costo de compra y precio de venta por unidad. El formulario muestra la ganancia bruta esperada y avisa cuando se vende por debajo del costo. El código/SKU deja de aparecer en formularios, búsquedas y listados.
- Cada venta conserva su costo unitario al cobrarla. Cambiar después el catálogo no altera los costos ni las ganancias históricas; las ventas anuladas se excluyen del reporte.
- Informes, CSV e impresión/PDF distinguen ingresos por productos, costo de productos vendidos y ganancia bruta. Los planes y otros gastos del gimnasio quedan fuera de esa ganancia.
- Los productos y ventas anteriores mantienen su costo sin registrar: no se les asigna cero ni el costo actual. Los reportes identifican las unidades pendientes y los importes parciales.
- Migración 025 sin pérdida de stock ni ventas. La gestión sin conexión conserva costos e históricos; el servidor mantiene un formato de sincronización compatible con las aplicaciones anteriores.
- Web, Windows y Android en 5.3.0; Android conserva paquete y firma y usa el código 5300. Se conserva la web 5.2.2 para sesiones abiertas.

## 5.2.2

- La cámara de recepción permanece habilitada al cambiar de pestaña del navegador, pantalla de gestión o método de registro. Se apaga con su botón o al terminar la sesión.
- El lector reanuda el vídeo al volver a la ventana y solicita otra captura si el sistema termina el flujo. El navegador o el sistema pueden suspender la captura en segundo plano.
- Windows abre los enlaces de WhatsApp en la aplicación instalada y recurre al navegador si no está disponible. El número del socio con código de país permite abrir el chat sin guardarlo en contactos; el envío se confirma en WhatsApp.
- Web, Windows y Android en 5.2.2; Android conserva paquete y firma y usa el código 5220. Se retiene la web 5.2.1 para sesiones abiertas.

## 5.2.1

- Respaldos exclusivos del superadministrador; los administradores de gimnasio no ven el apartado ni pueden usar sus API en la web, Android o Windows.
- Botón Respaldos por gimnasio en el panel del superadministrador, con creación, descarga, importación y restauración con contraseña, auditoría y verificación del gimnasio de origen.
- Se conservan las copias existentes y las protecciones automáticas antes de actualizar o recuperar datos.
- Página e instaladores actualizados a 5.2.1; Android conserva paquete y certificado y usa el código 5210.

## 5.2.0

- Android usa la gestión incluida como aplicación principal; se retiran la barra «Gestión / Lector sin conexión» y el selector de tema independiente.
- Windows usa la copia sincronizada del gimnasio, también al migrar una conexión remota anterior. Permite gestionar datos sin Internet y enviar los pendientes al reconectar.
- Tema, acento y densidad se guardan por gimnasio. Los administradores cambian la apariencia para los demás dispositivos, con aislamiento entre gimnasios y persistencia sin red.
- Reconexión y sincronización cada diez segundos durante la ejecución; intentos de conexión con límite de ocho segundos y transferencias con su propio plazo.
- Actualización de copias móviles 5.1.1 sin descargar de nuevo ni borrar sus pendientes. Se conservan el paquete, la firma Android y la autorización de siete días.
- APK Android con código 5200, instalador y portable Windows, página y código en 5.2.0.

## 5.1.1

- APK Android (código 5110), instalador y portable Windows recompilados con las fuentes actuales. Se mantienen el paquete y certificado Android.
- Color de acento por dispositivo y ajustes separados de Apariencia y Avisos y sonidos.
- Avisos del superadministrador a los gimnasios desde el panel, con importancia, vigencia y destinatarios. Llegan a la campana de alertas de cada gimnasio, se marcan como leídos por usuario y pueden retirarse antes de que venzan.
- El acceso deja de ofrecer la descarga de la versión portable de Windows; el instalador y el APK se mantienen.
- Las grabaciones de acceso pasan a ser «Acceso permitido» y «Acceso denegado»: la primera suena en cada escaneo válido, de entrada o de salida, y la segunda cuando el código no corresponde o está vencido. La sección Avisos y sonidos ofrece la opción «Audios de acceso permitido y denegado» y ofrece una prueba para cada caso.

## 5.1.0

- Gestión Android incluida en el APK y conectada a una copia SQLite del gimnasio para administradores: socios, planes, productos, cobros, credenciales, fotos, logotipo, configuración e informes sin Internet.
- Sincronización automática al recuperar conexión, volver a la aplicación y durante su uso. Los lotes persisten al reiniciar, los reintentos conservan sus identificadores y los conflictos no sobrescriben los cambios locales.
- Ampliación de una copia lectora anterior después de enviar sus accesos pendientes, sin borrar sus datos. Se conserva el paquete y la firma Android; código de compilación 5100.
- Las operaciones de cuenta central y los respaldos del servidor conservan su necesidad de Internet. La autorización local sigue siendo de siete días desde la última sincronización; las consultas y los pendientes se conservan al vencer.
- Web y Windows en 5.1.0 con el protocolo compatible; se conserva la interfaz web 5.0.0 para sesiones abiertas.

## 5.0.0

- Web, Android y Windows actualizados a 5.0.0; Android usa el código 5000 y conserva el paquete y su firma.
- Windows incorpora las mejoras web recientes: logotipo del gimnasio, marca de agua y estilo de credenciales, vista previa de tarjeta, ajustes del tema oscuro y consultas de movimientos y horas por socio.
- Descargas directas del APK, instalador Windows y portable desde el acceso y Configuración.
- Se conserva la interfaz publicada 4.8.2 para las sesiones abiertas.

## 4.8.2

- Añadidas las dos grabaciones proporcionadas: el primer audio para la entrada y el segundo para la salida, con volumen ajustado sin saturación.
- Nueva opción «Audios de entrada y salida» en Apariencia, seleccionada por defecto para las preferencias automáticas anteriores. Se mantienen las voces elegidas y la opción de silenciar los avisos.
- Las pruebas de entrada y salida reproducen las grabaciones sin añadir nombres ni voces sintetizadas.
- El lector Android incluye los audios para usarlos sin conexión y descarta avisos pendientes cuando llega un movimiento nuevo.
- Web, Windows y Android actualizados a 4.8.2; Android usa el código 4802. Se conserva la interfaz publicada 4.8.1 para las sesiones abiertas.

## 4.8.1

- Verde oliva `#636B2F` en los botones principales de web, Windows y Android, con texto blanco legible.
- Restauradas las superficies anteriores de los temas claro y oscuro, sin invertir los colores de las barras de navegación.
- Apariencia muestra vistas previas de ambos temas y agrupa los avisos y sus controles de voz.
- La barra lateral contraída deja de mostrar el QR sobre los iconos; el menú móvil conserva el nombre del gimnasio.
- Web, Windows y Android actualizados a 4.8.1; Android usa el código 4801. Se conserva la interfaz publicada 4.8.0 para las sesiones abiertas.

## 4.8.0

- Paleta común con blanco como base del tema claro, negro como base del oscuro y verde fosforescente `#B6FF00` como acento. La composición sigue la proporción visual 60/30/10 en superficies, navegación y acciones.
- Menús, cabeceras, tablas, formularios, caja, socios, recepción, informes y configuración comparten los colores. Los botones verdes usan texto negro; los controles y avisos mantienen contraste legible.
- Cambio rápido de tema desde la barra y desde el acceso. Android incluye el cambio de tema en su navegación nativa y conserva la elección al volver a abrir el lector sin conexión.
- Web, Windows y Android actualizados a 4.8.0; Android usa el código 4800. Se conserva la interfaz 4.7.1 para las sesiones abiertas.

## 4.7.1

- El inicio local permite abrir la cuenta del servidor central sin sustituir la base de la computadora. Windows conserva la conexión directa al reiniciar, evitando volver a una copia vinculada a otra cuenta.
- La cabecera identifica servidor central, servidor local, copia sincronizada, desconexión y cambios pendientes. La comprobación de salud conserva su ruta central al entrar en un gimnasio.
- Botón para mostrar y ocultar las contraseñas de acceso, alta, recuperación y configuración en web y Windows; también en el lector nativo Android.
- Android actualizado al código 4701. Se conservan los recursos web 4.7.0 para las sesiones abiertas.

## 4.7.0

- Diez voces en español, selección por nombre y pruebas de entrada y salida.
- Voces optimizadas con descarga paralela, motor comprimido y reutilización de avisos; velocidad entre 50 % y 300 %.
- Botón Guardar cambios en Apariencia.
- Importación de archivos .gympassbackup con comprobación de integridad e identidad del gimnasio; restauración confirmada con copia previa.
- Android (código 4700) y Windows actualizados, conservando la identidad y los datos de las aplicaciones.
- Se conserva la web 4.6.0 para las sesiones abiertas.

## 4.6.0

- Consulta de presencia optimizada para reducir el coste del historial en recepción, informes y mantenimiento, conservando el resultado anterior.
- Respuestas JSON grandes comprimidas con Brotli o gzip según el cliente; las respuestas pequeñas se envían directamente.
- Colores de temas compatibles con Chrome y Edge 109; objetivos de compilación fijados y nuevas comprobaciones de compatibilidad y compresión en la verificación.
- Android (código 4600) y Windows actualizados a 4.6.0 con el código compartido y la interfaz actuales, conservando identidad y datos.
- Se conservan los recursos web publicados de 4.5.7 para las sesiones abiertas. Windows mantiene Electron 45 y la política existente de distribución sin firma de código.

## 4.5.7

- Restaurados los módulos de cámara QR actuales y anteriores. Se entregan todos los archivos emitidos por Vite y se prueban las importaciones entre comillas invertidas y la decodificación real de una imagen QR.
- La sincronización de escritorio deja libre la copia local mientras espera a Internet. Conserva las ediciones y cobros hechos durante una descarga o confirmación pendiente; cerrar cancela la espera y conserva el lote para reintentar.
- La carga del panel y la comprobación de cierres automáticos comparten correctamente la cola, sin esperar una tarea que está detrás de la petición actual.
- Corregido el aviso de conexión de escritorio para no pedir que dos equipos estén en la misma red Wi-Fi.
- Android y Windows actualizados a 4.5.7, conservando identidad y datos.

## 4.5.6

- Login aislado por cuenta, sin bloqueo compartido entre usuarios detrás del proxy. Cuenta fallos, protege intentos simultáneos y admite proxies confiables configurados.
- Inicio en cuatro pasos, incluyendo creación y cobro del plan antes de usar el QR.
- Retirado el cambio de gimnasio de las cuentas normales; el superadministrador conserva el soporte.
- Fuente web y dependencias de compilación versionadas. GitHub verifica tipos, compila y despliega el artefacto probado.
- Retención de la interfaz actual y la anterior; retirada de recursos y descargas antiguas del directorio público.
- Módulos antiguos disponibles solo para consulta histórica autorizada; sus escrituras devuelven 410. Se conservan datos y migraciones.
- Los informes actuales de accesos y sus consultas guardadas siguen disponibles.
- Documentación de instalación, operación e historial separada.
- Android y Windows actualizados a 4.5.6.

El historial anterior se conserva en [HISTORIAL-HASTA-4.5.5.md](HISTORIAL-HASTA-4.5.5.md).
