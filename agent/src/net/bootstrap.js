// Servidor HTTP temporal SÓLO durante la ventana de emparejamiento, para descargar el
// certificado público de la CA en el móvil. No expone API ni datos: dos rutas estáticas.
import http from 'node:http';
import { isAllowedRemote } from './hosts.js';

export class BootstrapServer {
  #srv = null;
  constructor({ port, httpsPort, getPki }) { this.port = port; this.httpsPort = httpsPort; this.getPki = getPki; }

  start() {
    if (this.#srv) return;
    this.#srv = http.createServer((req, res) => {
      const { caPem, caDer, caFingerprint } = this.getPki();
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
      res.setHeader('Cache-Control', 'no-store');
      const url = (req.url ?? '/').split('?')[0];
      if (req.method !== 'GET') { res.writeHead(405).end(); return; }
      if (url === '/brepodeck-ca.crt') {
        res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="brepodeck-ca.crt"' });
        res.end(caDer); return;
      }
      if (url === '/brepodeck-ca.pem') { res.writeHead(200, { 'Content-Type': 'application/x-pem-file' }); res.end(caPem); return; }
      if (url !== '/') { res.writeHead(404).end(); return; }
      const host = (req.headers.host ?? '').split(':')[0].replace(/[^0-9a-zA-Z.-]/g, '');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">
<title>BrepoDeck · Instalar certificado</title>
<body style="font:16px system-ui;background:#05070d;color:#dfe8ff;padding:20px;line-height:1.5">
<h2 style="color:#3de1ff">BrepoDeck · Paso 1: confiar en tu PC</h2>
<ol><li>Pulsa <a style="color:#3de1ff" href="/brepodeck-ca.crt">descargar certificado</a>.</li>
<li>Comprueba que esta huella coincide con la que ves en la consola del PC (si no, no sigas):<br>
<code style="word-break:break-all;color:#ffcf5c">${caFingerprint}</code></li>
<li>Ajustes → Seguridad → Cifrado y credenciales → <b>Instalar desde almacenamiento</b> → elige el archivo → en «Uso de credenciales» elige <b>VPN y aplicaciones</b> (no «Wi-Fi»: Chrome no la usaría).</li>
<li>Cierra Chrome del todo desde Recientes y vuelve a abrirlo.</li>
<li>Después abre <a style="color:#3de1ff" href="https://${host}:${this.httpsPort}/">https://${host}:${this.httpsPort}</a> o escanea el QR de nuevo.</li></ol>
<p style="opacity:.7">Esta página sólo existe mientras la ventana de emparejamiento está abierta.</p>`);
    });
    this.#srv.on('connection', (s) => { if (!isAllowedRemote(s.remoteAddress)) s.destroy(); });
    this.#srv.on('error', (e) => console.warn(`[bootstrap] ${e.message}`));
    this.#srv.listen(this.port, '0.0.0.0');
  }

  stop() { this.#srv?.close(); this.#srv?.closeAllConnections?.(); this.#srv = null; }
}
