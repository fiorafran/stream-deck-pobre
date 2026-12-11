# BrepoDeck

Convierte un móvil Android en una **estación de mando** para tu PC Windows: Stream Deck táctil, monitor de hardware en tiempo real, diagnóstico inteligente, lanzador de juegos, mercados, agenda y asistente. Todo es local, cifrado y sin costes.

```
 Móvil (PWA)    ──TLS 1.2+ · USB (adb reverse) / Wi-Fi / LAN──►  Agente Node.js (PC)
  clave ECDSA no extraíble                                      ├─ sampler.ps1  (telemetría, sólo lectura)
  firma desafíos y confirmaciones                               ├─ actuator.ps1 (operaciones cerradas)
                                                                └─ CA local, DPAPI, auditoría encadenada
```

## Funciones

- **Monitorización**: CPU (por núcleo, MHz), GPU, RAM, discos, red, procesos, temperaturas, voltajes, ventiladores, potencia y salud SMART de los SSD (con LibreHardwareMonitor), y FPS / 1 % low / tiempo de fotograma de cualquier juego, leídos de las trazas de Windows sin instalar nada. Historial de 10 min a 1 s y de 2 h a 10 s.
- **Diagnóstico**: reglas térmicas, de *throttling*, de voltajes ATX y de ventiladores parados; anomalías EWMA; fugas de memoria; subidas de datos en reposo; puertos nuevos a la escucha; causas de caídas de FPS; puntuación de salud y recomendaciones con un botón para aplicarlas.
- **Deck**: botones configurables por perfil (gaming, trabajo, streaming, trading), multimedia, volumen, atajos, macros, RGB (OpenRGB), ventiladores (FanControl), planes de energía, bloqueo, apagado y reinicio (con confirmación firmada).
- **Lanzador**: Steam (con carátulas), Epic y Menú Inicio.
- **Widgets**: tablero editable (mover, redimensionar ancho × alto, añadir) con cuadrícula configurable (columnas, alto de fila, separación), reloj, tiempo, agenda ICS, criptomonedas, acciones e índices con gráficos interactivos.
- **Asistente** local por voz o texto (sin nube), con intenciones sobre el estado del PC y acciones de la lista blanca.
- **Responsive**: se adapta a móvil (vertical u horizontal), tablet y PC; el deck tiene filas × columnas configurables y gira solo en vertical.
- **UX**: perfil automático según el juego o programa en primer plano, modo ambiente, Wake Lock, ahorro de batería y vibración háptica.

## Seguridad (resumen)

TLS con CA propia restringida a IPs privadas · emparejamiento por QR o PIN (3 min, 5 intentos, un solo uso) · autenticación por firma ECDSA de desafíos · sesiones de 15 min ligadas a la IP · permisos por dispositivo con mínimo privilegio · acciones sólo de una lista blanca validada (anti-inyección) · confirmación firmada para operaciones críticas · límites de peticiones y bloqueo progresivo · protección contra DNS rebinding, CORS y CSP estricta · secretos cifrados con DPAPI · auditoría HMAC encadenada y verificable · revocación inmediata · sin acceso desde Internet ni administración web.

Detalles en [docs/SEGURIDAD.md](docs/SEGURIDAD.md) y [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Instalación en 2 minutos

1. Descarga el proyecto (botón **Code → Download ZIP** en GitHub, o `git clone`) y descomprímelo donde quieras.
2. Haz **doble clic en `instalar.cmd`**. El instalador:
   - instala Node.js LTS con `winget` si no lo tienes,
   - instala las dependencias del agente (sin ejecutar scripts de terceros),
   - te pregunta si quieres abrir el firewall **sólo para tu red local**, instalar **LibreHardwareMonitor** (sensores), activar el **contador de FPS** y **arrancar al iniciar sesión**,
   - arranca el agente con el emparejamiento abierto.
3. En el móvil, abre la dirección que muestra la consola, instala la CA y escanea el QR (o escribe el PIN). Detalles en [docs/INSTALACION.md](docs/INSTALACION.md).

Para desinstalar: `powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall` (quita tareas y reglas; tus datos quedan en `%LOCALAPPDATA%\BrepoDeck`).

Cada instalación es independiente: genera su propia CA, sus claves y su registro de auditoría. Nada sale de tu red.

### Instalación manual

```powershell
cd agent
npm ci --ignore-scripts
npm run pair
```

## Estructura

```
agent/   agente Node.js (sin dependencias nativas), scripts PowerShell y pruebas e2e
web/     PWA en JavaScript sin framework ni compilación
docs/    arquitectura, seguridad e instalación
tools/   generador de iconos y servidor de desarrollo
```
