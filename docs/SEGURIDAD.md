# BrepoDeck — Seguridad (Security & Privacy by Design)

## 1. Activos y adversarios
| Activo | Amenaza |
|---|---|
| Control del PC (acciones, macros, apagado) | Otro equipo de la LAN, app maliciosa en el móvil, robo del móvil |
| Telemetría y agenda (privacidad) | Escucha en Wi-Fi, MITM, ARP spoofing |
| Clave de la CA y secretos (URLs ICS) | Malware sin privilegios, copia de disco |
| Integridad del registro de auditoría | Borrado/manipulación para ocultar uso |

Fuera de alcance: malware ya ejecutándose como el usuario en el PC (ya tiene control total).

## 2. Controles (mapeo OWASP)
| Control | Implementación | OWASP |
|---|---|---|
| **TLS** | HTTPS con TLS ≥ 1.2, ECDSA P-256, suites AEAD. CA local con *Name Constraints* (sólo 10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, `localhost`). | A02, ASVS V9 |
| **Anti-MITM** | El móvil confía sólo en la CA instalada; la huella SHA-256 se muestra en el PC al emparejar para verificarla. | A02 |
| **Emparejamiento** | Ventana de 3 min abierta *sólo desde la consola del PC*. QR (token 256 bits en el *fragment* `#`, nunca viaja en URLs de log) o PIN de 6 dígitos (máx. 5 intentos, después la ventana se cierra). Un solo uso. | A07 |
| **Autenticación de dispositivo** | Cada móvil genera un par ECDSA P-256 **no extraíble** (WebCrypto). El PC guarda sólo la clave pública. Login = desafío aleatorio de un solo uso (60 s) firmado, ligado al `agentId`. | A07, ASVS V2 |
| **Sesiones** | Token aleatorio 256 bits, se guarda sólo su SHA-256 en memoria, TTL 15 min, ligado a la IP, máx. 3 por dispositivo, revocables. | A07, ASVS V3 |
| **Mínimo privilegio** | Scopes por dispositivo (`telemetry:read`, `media:control`, `power:control`…). `process:control` y `admin` desactivados por defecto. Edición de macros sólo en el PC. | A01 |
| **Operaciones críticas** | Apagar/reiniciar/suspender/matar proceso/macros marcadas: el servidor emite un *nonce* de confirmación (30 s); el usuario mantiene pulsado 1,5 s y el móvil **firma** acción + hash de parámetros. Apagado/reinicio con 60 s de margen cancelable. | A01, A04 |
| **Sin inyección de comandos** | Lista blanca de acciones; `execFile` con arrays de argumentos (nunca shell); parámetros validados por esquema estricto (sin claves desconocidas); apps sólo por ID del catálogo; el *actuator* acepta un enum cerrado de operaciones y re-valida tipos. | A03 |
| **Validación de solicitudes** | JSON ≤ 32 KB, `Content-Type` obligatorio, esquemas con tipos/longitudes/patrones, cabecera `Host` en lista blanca (anti DNS-rebinding), CORS sólo a orígenes del propio agente. | A03, A05 |
| **Fuerza bruta** | Token bucket por IP y por ruta + bloqueo exponencial tras fallos (hasta 15 min). Respuestas de error homogéneas (sin enumeración de dispositivos). | A07 |
| **Sin exposición pública** | Conexiones de IP no privadas se cortan en el socket. Regla de firewall sólo perfil *Privado* y `LocalSubnet`. Sin UPnP, sin relays, sin nube. | A05 |
| **Secretos cifrados** | Clave de la CA, clave TLS, clave HMAC de auditoría y URLs ICS cifradas con **DPAPI** (usuario actual + entropía). Carpeta de datos con ACL sólo para el usuario y SYSTEM. | A02 |
| **Auditoría** | JSONL append-only con cadena de hashes y HMAC por entrada: `node src/cli.js audit-verify` detecta cualquier modificación o borrado intermedio. | A09 |
| **Revocación** | `node src/cli.js revoke <id>` o tecla `R` en la consola; efecto inmediato (se invalidan sesiones activas y streams). | A07 |
| **Cabeceras** | CSP estricta sin `unsafe-inline`, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy: no-referrer`, COOP/CORP, `Permissions-Policy`. | A05 |
| **Cadena de suministro** | 1 dependencia (`qrcode`) fijada con lockfile; `npm ci --ignore-scripts`. Frontend sin dependencias. | A06, A08 |

## 3. Privacidad
- Todo local. Las únicas salidas a Internet son las integraciones que el usuario activa (clima con
  coordenadas redondeadas a 2 decimales, cotizaciones por símbolo, URLs ICS propias), siempre **desde el PC**: el móvil no habla con terceros.
- El dictado por voz usa el reconocimiento de Chrome (puede procesarse en servidores de Google):
  **desactivado por defecto**, se avisa al activarlo. El asistente de texto es 100 % local.
- Sin analítica, sin telemetría de producto.
- Contador de FPS: `fps-setup` añade al usuario al grupo local «Usuarios del registro de rendimiento»
  (permite leer trazas y contadores de rendimiento del sistema, no administrar). El lector sólo habilita los
  eventos de presentación de fotogramas (DXGI, D3D9 y la palabra clave «Present» de DxgKrnl), los procesa en memoria
  y sólo conserva nombre de proceso y tiempos de fotograma. `fps-setup --undo` retira el permiso.

## 4. Nota importante sobre USB
Con `adb reverse` el tráfico del móvil llega al PC desde `127.0.0.1`. Por eso **la IP loopback no se
considera de confianza**: no existe ninguna interfaz de administración web; la administración
(emparejar, revocar, scopes) sólo se hace desde la consola del agente o la CLI local.

## 5. Procedimientos
- **Móvil perdido**: `node src/cli.js revoke <id>` (o `revoke-all`).
- **Sospecha de compromiso de la CA**: `node src/cli.js reset-pki` y reinstalar la CA en el móvil.
- **Verificar auditoría**: `node src/cli.js audit-verify`.
