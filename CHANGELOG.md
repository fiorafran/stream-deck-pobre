# Cambios

Versionado [semántico](https://semver.org/lang/es/): mientras sea 0.x, cada versión *minor* puede traer cambios
importantes. La versión vive en `agent/package.json`.

## 0.2.0
- **FPS sin dependencias**: FPS, 1 % low y tiempo de fotograma de cualquier juego (DirectX, Vulkan, OpenGL),
  leídos de las trazas de rendimiento de Windows. Sustituye a PresentMon. Configuración única:
  `node src/cli.js fps-setup` (también lo ofrece el instalador) y volver a iniciar sesión en Windows.
- Respaldo con el sensor de FPS del driver de AMD (vía LibreHardwareMonitor) si falta el permiso.
- **Salud de discos**: vida restante SMART de SSD/NVMe en el widget nuevo «Salud de discos», alertas al bajar
  del 30 % y del 10 %, y recomendaciones en el diagnóstico.

## 0.1.0
- Nuevo nombre: **BrepoDeck** (antes NexoDeck). Migración automática de datos, secretos, emparejamiento y
  ajustes del móvil, sin volver a emparejar.
- Auditoría: bloqueo entre procesos y verificación que distingue escrituras simultáneas de alteraciones.
- Guía de instalación del certificado como «VPN y aplicaciones» y nota sobre Android 8.

## 0.0.1
- Primera versión publicada.
