# Verificación 5.9.0

La web y la interfaz incluida en Android y Windows se construyeron desde las fuentes actuales y declaran la versión 5.9.0. La retención de web conserva 5.8.0 para las sesiones abiertas.

La verificación automatizada de la fuente terminó con 80 comprobaciones de integración y 176 pruebas, todas aprobadas. La interfaz web se compiló con TypeScript y Vite; la interfaz móvil incluida en el APK declara `5.9.0` en `mobile-release.json` y conserva su huella HTML.

Android: APK firmado con el paquete `local.gympass.controlacceso.mobile`, código 5900, versión 5.9.0 y certificado SHA-256 `a6735a9d424cb835fac4e5ca05f08df8cd9bd9007bdb8cf32f4fa42492187ded`, el mismo de las entregas anteriores. La compilación usa páginas de 16 KiB. No había un emulador o dispositivo ADB conectado para realizar la prueba de arranque.

Windows: instalador x64 generado con Electron 45.0.0. Se comprobó el arranque y cierre del ejecutable empaquetado en modo headless con un perfil temporal; el manifiesto incluido declara 5.9.0. La distribución conserva la política anterior y no incluye firma de código de Windows. El portable no forma parte de esta entrega.

Las huellas y tamaños de los dos binarios publicados figuran en `client-releases/5.9.0.json` y `client-releases/GymPASS-5.9.0-SHA256.txt`.
