# Instalación de BrepoDeck

Todo es gratuito y open source. Nada abre puertos a Internet: el agente sólo acepta clientes de la red local (o por USB) y sólo dispositivos emparejados.

## 1. Agente en el PC (Windows 10/11)

**Forma rápida:** doble clic en `instalar.cmd` (en la carpeta raíz). Hace los pasos 1 y 2, las reglas de firewall, LibreHardwareMonitor y el arranque automático, preguntando antes cada cosa. Opciones: `install.ps1 -Yes` (acepta todo), `-NoStart`, `-Uninstall`.

**Forma manual:**

1. Instala **Node.js 20 o superior** (LTS) desde nodejs.org (o `winget install OpenJS.NodeJS.LTS`).
2. En una terminal, desde la carpeta del proyecto:

   ```powershell
   cd agent
   npm ci --ignore-scripts
   npm run pair
   ```

   `--ignore-scripts` evita ejecutar scripts de terceros durante la instalación. La única dependencia es `qrcode`.
3. El primer arranque crea, en `%LOCALAPPDATA%\BrepoDeck` (con permisos sólo para tu usuario):
   - una **CA local** propia (ECDSA P-256, restringida por *Name Constraints* a IPs privadas y `localhost`),
   - el certificado TLS del servidor (se vuelve a emitir solo si cambia tu IP),
   - `secrets.bin`, cifrado con **DPAPI** de tu usuario (claves privadas, clave de auditoría, URLs de calendario).
4. La consola muestra la **huella de la CA**, los códigos QR y un **PIN** de 6 dígitos válido 3 minutos.

### Teclas de la consola

| Tecla | Acción |
|---|---|
| P | Abrir una ventana de emparejamiento (QR + PIN, 3 min) |
| X | Cerrarla |
| D | Ver dispositivos y sesiones |
| R | Revocar un dispositivo |
| A | Verificar la integridad de la auditoría |
| L | Últimas entradas de auditoría |
| S | Resumen de telemetría |
| H / Q | Ayuda / salir |

### Comandos

```powershell
node src/cli.js devices
node src/cli.js revoke <deviceId>
node src/cli.js revoke-all
node src/cli.js scopes <deviceId> +process:control -power:control
node src/cli.js audit-verify
node src/cli.js ics-add "Personal" https://…/basic.ics
node src/cli.js ics-list
node src/cli.js ics-remove <n>
node src/cli.js reset-pki
node src/cli.js firewall
node src/cli.js lhm-setup
```

`scopes` sin argumentos lista los permisos disponibles. `process:control` y `admin` no se conceden por defecto.

### Cortafuegos (Wi-Fi/LAN)

`node src/cli.js firewall` imprime la regla recomendada: entrada TCP 8443 (y 8080 sólo para el arranque) limitada al perfil **Privado** y a `LocalSubnet`. Ejecútala en una terminal de administrador. Comprueba que tu red Wi-Fi esté marcada como *Privada* en Windows. Para USB no hace falta ninguna regla.

### Arranque automático (opcional)

El instalador crea la tarea `\BrepoDeck\Agente` («Al iniciar sesión», con tu usuario y **sin** privilegios elevados, que no necesita), que abre el agente en una ventana minimizada. Para hacerlo a mano, crea una tarea igual que ejecute `node <carpeta>\agent\src\cli.js start`.

## 2. Móvil (Android)

### 2.1 Instalar la CA local (una vez)

Sin este paso Chrome muestra «La conexión no es privada» y, aunque pulses *Continuar*, el aviso vuelve cada cierto tiempo y la app no se puede instalar.

Pulsa **P** en la consola del agente: mientras la ventana de emparejamiento está abierta (3 minutos), el agente sirve la CA por HTTP en `http://<IP-del-PC>:8080`.

1. En el móvil abre esa dirección con Chrome y descarga `brepodeck-ca.crt`.
2. **Compara la huella SHA-256** que muestra la página con la de la consola del PC. Si no coincide, no la instales.
3. Ajustes → Seguridad → Cifrado y credenciales → **Instalar desde almacenamiento** → elige `brepodeck-ca.crt`.
4. Ponle un nombre y, en **Uso de credenciales**, elige **VPN y aplicaciones** (en Android 11+: *Certificado de CA*). ⚠️ Si eliges **Wi-Fi**, Android la guarda sólo para redes Wi-Fi y Chrome la ignora.
5. Comprueba que aparece en *Cifrado y credenciales → Credenciales de confianza → pestaña Usuario*. Cierra Chrome del todo (desde Recientes) y vuelve a abrirlo.

Android pide tener un bloqueo de pantalla (PIN, patrón o contraseña) para instalar certificados, y puede mostrar el aviso «la red podría estar supervisada»: es el mensaje estándar cuando hay una CA de usuario.

La CA sólo puede firmar certificados para IPs privadas y `localhost`. Aunque alguien la robara, no serviría para suplantar sitios de Internet.

### 2.2 Abrir y emparejar

1. Abre en Chrome la URL `https://<IP-del-PC>:8443` (o escanea el QR de la consola: lleva el token en el fragmento `#pair=…`, que nunca viaja al servidor).
2. Si no usas QR, pulsa **Emparejar** e introduce el PIN.
3. El móvil genera una clave **ECDSA no extraíble** (WebCrypto + IndexedDB). A partir de aquí cada sesión se abre firmando un desafío de un solo uso.
4. Menú de Chrome → **Instalar aplicación** (o *Agregar a la pantalla principal*).
   - **Android 8.x:** Chrome genera una app con código para Android 9+ que se cierra al abrirla («BrepoDeck se detuvo»). Desinstálala y usa un acceso directo: si el icono lleva la insignia de Chrome funciona bien, y la pantalla completa también.
5. **Pantalla completa**: al primer toque la app oculta las barras de Chrome y de Android y fija el modo horizontal. Si sales con el gesto de atrás, vuelve a entrar con el siguiente toque. El botón ⛶ de la barra superior la activa o la desactiva, y en *Ajustes → Apariencia* puedes dejarla sólo manual.

### 2.3 Conexión por USB (opcional, la más robusta)

1. Descarga **Android SDK Platform-Tools** de developer.android.com y descomprímelo en `agent\tools\platform-tools\` (debe quedar `agent\tools\platform-tools\adb.exe`).
2. En el móvil activa *Opciones de desarrollador → Depuración USB* y acepta la huella RSA del PC.
3. El agente ejecuta `adb reverse tcp:8443 tcp:8443` automáticamente cada 5 s. En el móvil abre `https://localhost:8443`.

La PWA prueba primero USB, luego las direcciones conocidas y por último busca el PC en tu `/24`.

## 3. Componentes opcionales

| Para | Instala | Notas |
|---|---|---|
| Temperaturas, voltajes, ventiladores, potencia | **LibreHardwareMonitor** | Ver el apartado 3.1. Sin él se ven carga, frecuencias, RAM, discos, red y GPU. |
| FPS, 1 % low y frametime | **Nada** (lo trae Windows) | Ver el apartado 3.2. Una sola vez: `node src/cli.js fps-setup`. |
| RGB | **OpenRGB** | Activa *SDK Server* (127.0.0.1:6742). Los perfiles se guardan en OpenRGB y se cargan desde el móvil. |
| Perfiles de ventiladores | **FanControl** | Guarda configuraciones como `silencio.json` / `gaming.json` y ajusta `fanProfiles` en `%LOCALAPPDATA%\BrepoDeck\config.json`. |
| Calendario | Enlace **ICS** privado (Google, Outlook, Nextcloud…) | `node src/cli.js ics-add`. La URL se guarda cifrada con DPAPI. |

### 3.1 LibreHardwareMonitor (sensores)

```powershell
winget install LibreHardwareMonitor.LibreHardwareMonitor
node src/cli.js lhm-setup
```

`lhm-setup` pide **una vez** permiso de administrador (UAC) y:

- configura LHM para arrancar minimizado en la bandeja, con su servidor web en el puerto 8085 y **autenticación** con un token aleatorio;
- crea la regla de firewall **«BrepoDeck: bloquear LHM desde la red»**: LHM 0.9.x no permite escuchar sólo en 127.0.0.1, así que el puerto queda bloqueado para cualquier equipo de la red (el agente lo lee por loopback, que no pasa por el firewall);
- registra la tarea programada `\BrepoDeck\LibreHardwareMonitor`, que lo inicia al entrar en Windows con privilegios elevados y sin aviso UAC (necesita el driver PawnIO, que winget instala como dependencia).

Desde la versión 0.9.5, LHM ya no publica WMI: el agente lee `http://127.0.0.1:8085/data.json` y toma las credenciales del propio `LibreHardwareMonitor.config`, que sólo tu usuario puede leer. Para deshacerlo, borra la tarea y la regla de firewall y desinstala con `winget uninstall LibreHardwareMonitor.LibreHardwareMonitor`.

Los datos de tiempo (Open-Meteo), cripto (CoinGecko) y bolsa (Yahoo Finance) no requieren registro ni claves. Las coordenadas se redondean a ~1 km antes de consultarse.

### 3.2 Contador de FPS

BrepoDeck lee los FPS de cualquier juego (DirectX 9 a 12, Vulkan y OpenGL; en ventana, sin bordes o pantalla
completa) de las **trazas de rendimiento de Windows**, la misma fuente que usan PresentMon o la barra de juego.
No descarga ni instala nada.

Windows sólo deja leer esas trazas a los administradores y al grupo local **«Usuarios del registro de
rendimiento»**. Para no ejecutar el agente como administrador:

1. `node src/cli.js fps-setup` (el instalador también lo ofrece). Acepta el aviso de Windows: añade tu usuario a ese grupo.
2. **Cierra sesión en Windows y vuelve a entrar** (o reinicia). Los grupos se aplican al iniciar sesión.
3. Abre un juego: el widget **FPS** muestra el juego en primer plano con FPS, 1 % low y tiempo de fotograma.

El grupo sólo concede leer contadores y trazas de rendimiento; no da permisos de administrador. Para quitarlo:
`node src/cli.js fps-setup --undo`.

Sin ese permiso, con una GPU AMD y LibreHardwareMonitor, se usa como respaldo el sensor de FPS del driver
(sólo juegos a pantalla completa, sin 1 % low).

## 4. Macros

Las macros se editan **sólo en el PC**, en `%LOCALAPPDATA%\BrepoDeck\macros.json` (se crea un ejemplo). Cada paso es uno de estos tipos: `keys` (combinación de teclas), `text`, `delay` (ms), `media`, `launch` (ID del lanzador) o una acción de la lista blanca con sus `params`. El agente valida el archivo al cargarlo y rechaza pasos desconocidos. Desde el móvil sólo se pueden **ejecutar**.

## 5. Desarrollo

- Pruebas extremo a extremo (agente aislado en 18443, móvil simulado): `npm test` en `agent\`.
- Interfaz en el navegador de escritorio sin instalar la CA (sólo desarrollo, escucha en 127.0.0.1):
  `node tools/dev-server.mjs <BREPO_DATA> 8443 5199` y abre `http://localhost:5199`.
- Variable `BREPO_DATA` para usar otra carpeta de datos.

## 6. Resolución de problemas

| Síntoma | Solución |
|---|---|
| El móvil no encuentra el PC | Misma red, perfil *Privado*, regla de cortafuegos, o usa USB. |
| FPS «falta permiso (fps-setup)» o «no disponible» | Ejecuta `node src/cli.js fps-setup` y **vuelve a iniciar sesión en Windows**. Si ya lo hiciste y sigue igual, reinicia el agente. «Sin juego en primer plano» es normal fuera de un juego: se muestran los FPS de la ventana activa. |
| «Conexión no privada» | Falta la CA en el móvil, se instaló como **Wi-Fi** en vez de *VPN y aplicaciones* (apartado 2.1), o cambiaste de PC (`reset-pki` crea otra CA y hay que reinstalarla). |
| «BrepoDeck se detuvo» al abrir la app instalada | Android 8.x: ver el apartado 2.2, paso 4. |
| Venía de NexoDeck | El agente migra solo `%LOCALAPPDATA%\NexoDeck` a `BrepoDeck` (con el agente cerrado) y el móvil conserva el emparejamiento. La CA instalada en el móvil sigue llamándose «NexoDeck Local CA» y es válida. Para renombrar la tarea de LibreHardwareMonitor, repite `node src/cli.js lhm-setup`. |
| No hay temperaturas | LibreHardwareMonitor no está abierto como administrador. |
| «Sesión caducada» | Normal tras 15 min o al cambiar de IP. Se renueva sola con la clave del dispositivo. |
| Móvil perdido | `node src/cli.js revoke <id>` o tecla R. El efecto es inmediato. |
