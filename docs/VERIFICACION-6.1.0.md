# Verificación GymPASS 6.1.0

## Aprobado

- `npm run verify` del proyecto web: compilación, 85 comprobaciones y 235 pruebas aprobadas.
- Prueba nativa de versión: web, Android y Windows informan 6.1.0; Android usa código 6100.
- Suite móvil: 90 pruebas aprobadas.
- APK: paquete `local.gympass.controlacceso.mobile`, versión 6.1.0, código 6100, firma V2 válida y certificado igual al de 6.0.0.
- Windows: el ejecutable empaquetado x64 arrancó con datos aislados y respondió correctamente en `/api/health`.

## Observación del checkout nativo

La suite histórica completa de `acceso` quedó en 643 aprobadas y 46 fallidas. Los fallos son incompatibilidades preexistentes entre ese checkout y sus tests —por ejemplo, tests que esperan nombres de navegación antiguos o mocks sin `./navigation`—; el test específico de versión, la suite móvil y los smoke tests de los binarios sí pasan.

## Artefactos

- `GymPASS-Android-6.1.0.apk`: 69,106,293 bytes.
- `GymPASS-Setup-6.1.0.exe`: 149,059,440 bytes.
- Huellas: `client-releases/GymPASS-6.1.0-SHA256.txt`.
