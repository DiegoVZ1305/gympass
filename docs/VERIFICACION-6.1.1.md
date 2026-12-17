# Verificación GymPASS 6.1.1

## Aprobado

- Web: compilación, 85 comprobaciones y 249 pruebas aprobadas.
- Android: APK release firmado, paquete `local.gympass.controlacceso.mobile`, versión 6.1.1, código 6110, firma V2 válida y certificado igual al de 6.1.0.
- Móvil: 90 pruebas aprobadas y TypeScript sin errores.
- Windows: 34 pruebas nativas/versionado aprobadas; el portable x64 arrancó con datos aislados y respondió correctamente en `/api/health`.

## Límites

- No había un emulador o teléfono ADB conectado; no se ejecutó el smoke test físico de Android.
- El ejecutable Windows no incluye firma Authenticode.

## Artefactos

- `GymPASS-Android-6.1.1.apk`: 69,113,089 bytes.
- `GymPASS-Setup-6.1.1.exe`: 149,496,226 bytes.
- Huellas: `client-releases/GymPASS-6.1.1-SHA256.txt`.
