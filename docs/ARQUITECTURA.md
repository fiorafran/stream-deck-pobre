# BrepoDeck — Arquitectura

> Convierte un móvil Android (desde Android 8, también gama baja) en una estación de mando
> segura para un PC con Windows: Stream Deck + monitor de hardware + centro de información.

## 1. Visión general

```
┌──────────────────────── PC Windows ─────────────────────────────┐
│  BrepoDeck Agent (Node.js ≥ 20, 1 dependencia: qrcode)           │
│                                                                  │
│  ┌─────────────┐  JSON lines  ┌───────────────────────────────┐ │
│  │ sampler.ps1 │────────────▶ │ Telemetría  → Historial (1 h) │ │
│  │ (solo lect.)│              │            → Anomalías/IA-rule│ │
│  └─────────────┘              │            → Alertas          │ │
│  ┌─────────────┐  stdin/out   ├───────────────────────────────┤ │
│  │ actuator.ps1│◀──────────── │ Registro de ACCIONES          │ │
│  │ (ops fijas) │              │ (lista blanca + scopes +      │ │
│  └─────────────┘              │  confirmación firmada)        │ │
│  Trazas ETW de Windows (FPS)  ├───────────────────────────────┤ │
│  LibreHardwareMonitor (WMI)   │ Seguridad: PKI local, pairing,│ │
│  OpenRGB SDK (127.0.0.1)      │ sesiones, rate-limit, auditoría│ │
│  adb reverse (USB)            ├───────────────────────────────┤ │
│                               │ Integraciones: Open-Meteo,    │ │
│                               │ CoinGecko, Yahoo, ICS         │ │
│                               └──────────────┬────────────────┘ │
│                          HTTPS :8443 (TLS 1.2+, CA local)        │
└──────────────────────────────────────────────┼──────────────────┘
                     USB (adb reverse) │ Wi-Fi │ LAN
┌──────────────────────────────────────┴──────────────────────────┐
│ Móvil — PWA BrepoDeck (Chrome, sin framework, sin build)          │
│  • Clave ECDSA P-256 no extraíble (WebCrypto + IndexedDB)        │
│  • Descubrimiento: USB → últimas IP → escaneo de subred /24      │
│  • Widgets, Deck, Launcher, Mercados, Agenda, Diagnóstico,       │
│    Asistente (texto/voz), perfiles auto por contexto             │
└──────────────────────────────────────────────────────────────────┘
```

### Por qué así
| Decisión | Motivo |
|---|---|
| **Agente Node.js** sin framework | Ya instalado, arranque rápido, ~40 MB RAM, superficie de ataque mínima (1 dependencia). |
| **Helpers PowerShell persistentes** | Acceso nativo a contadores de rendimiento, SendInput, Core Audio y WinRT sin compilar nada ni instalar SDKs. Procesos separados: el *sampler* sólo lee; el *actuator* sólo acepta un conjunto cerrado de operaciones. |
| **PWA en lugar de APK** | Sin Android Studio ni firma; actualizaciones instantáneas desde el PC; Chrome en Android 8.1 soporta WebCrypto, Service Workers, Wake Lock, Web Speech y Vibration. |
| **Fetch-streaming (SSE)** en vez de WebSocket | Permite cabecera `Authorization` (EventSource no), cero dependencias, reconexión trivial. |
| **CA local propia con Name Constraints** | TLS real y anti-MITM sin servicios externos; aunque la CA se robase, sólo puede emitir para IP privadas y `localhost`. |

## 2. Conectividad y descubrimiento automático

1. **USB**: si existe `adb` (Android Platform-Tools, gratuito), el agente detecta el teléfono cada 5 s y
   ejecuta `adb reverse tcp:8443 tcp:8443`. En el móvil el PC aparece como `https://localhost:8443`.
   Latencia mínima y funciona sin red.
2. **Wi-Fi / LAN**: el certificado del servidor incluye todas las IP privadas del PC y se re-emite
   automáticamente (firmado por la misma CA) si cambian, por lo que el móvil sigue confiando.
3. **Descubrimiento en la PWA**: prueba en paralelo `localhost` (USB) y las últimas IP conocidas;
   si ninguna responde, escanea la subred /24 (`/api/hello`, 32 sondas concurrentes) y verifica que
   el `agentId` coincide con el emparejado. Preferencia: USB > LAN cableada > Wi-Fi.
4. El *shell* de la PWA queda en caché del Service Worker: arranca aunque el origen de instalación
   no esté disponible y se conecta por cualquier otra vía (CORS restringido a los orígenes del propio agente).

## 3. Módulos del agente (`agent/src`)

| Módulo | Responsabilidad |
|---|---|
| `crypto/asn1.js`, `crypto/pki.js` | Codificador DER mínimo; CA ECDSA P-256 (10 años, name constraints) y certificado de servidor (1 año, renovación automática). |
| `crypto/dpapi.js` | Cifrado de secretos con Windows DPAPI (ámbito usuario + entropía adicional). |
| `security/*` | Emparejamiento, autenticación por desafío-firma, sesiones, scopes, confirmación firmada, rate-limit, bloqueo progresivo, auditoría encadenada con HMAC, validación de esquemas. |
| `telemetry/*` | Sampler de contadores + LibreHardwareMonitor (incluida salud SMART de discos), normalización, historial y FPS: `scripts/fpsetw.ps1` abre una sesión ETW en tiempo real con los eventos de presentación de DXGI, D3D9 y DxgKrnl (los mismos que usa PresentMon) y entrega tiempos de fotograma por proceso; se muestran los del proceso en primer plano. Respaldo: sensor «Fullscreen FPS» del driver de AMD vía LHM. |
| `diagnostics/*` | Detección de anomalías (EWMA + z-score robusto, tendencias), reglas expertas, puntuación de salud, recomendaciones, vigilancia de seguridad (puertos nuevos, subida anómala en reposo). |
| `actions/*` | Registro en lista blanca: multimedia, volumen, energía, planes de energía, launcher, macros, RGB (OpenRGB), ventiladores (FanControl), procesos. |
| `integrations/*` | Clima (Open-Meteo), cripto (CoinGecko), acciones/índices (Yahoo Finance chart API), calendario (ICS + agenda local). Con caché y sin claves de API. |
| `assistant/intents.js` | Asistente local por reglas en español (texto o voz); toda acción pasa por los mismos permisos/confirmaciones. Punto de extensión para un LLM futuro. |
| `server.js` | HTTPS, router, cabeceras de seguridad, CORS estricto, streaming. |

## 4. Funciones "centro de operaciones"
- **Perfiles por contexto**: cambia automáticamente a *Gaming* al detectar un juego en primer plano,
  *Streaming* con OBS, *Trading* con TradingView/broker, *Trabajo* con IDE/Office (reglas editables).
- **Puntuación de salud** 0–100 y **sesiones de juego** (FPS medio, 1 % low, temperaturas máximas).
- **Centinela**: alerta si aparece un puerto de escucha nuevo o hay subida de red sostenida con el PC inactivo.
- **Detección de fugas de memoria** por regresión lineal del consumo por proceso.
- **Modo ambiente**: tras inactividad muestra reloj + métricas clave atenuadas (ahorro de batería/pantalla).
- **Now Playing**: título/artista de Spotify, navegador, etc. vía WinRT.

## 5. Bajo consumo
- Muestreo 1 s con clientes conectados, 5 s sin ellos (el detector de anomalías sigue activo).
- La PWA corta el stream cuando la pantalla está oculta, usa `requestAnimationFrame` sólo al dibujar,
  sin `backdrop-filter` por defecto (costoso en GPUs de móviles modestos) y respeta `prefers-reduced-motion` y batería baja.

## 6. Extensibilidad
- Nueva acción: añadir una entrada a `actions/registry.js` (id, scope, esquema, `critical`, `run`).
- Nuevo widget: registrar un renderer en `web/js/widgets.js`.
- Asistente IA (futuro): `assistant/intents.js` expone `resolve(text)`; un proveedor LLM sólo podría
  devolver *ids de acciones del catálogo*, nunca comandos.
