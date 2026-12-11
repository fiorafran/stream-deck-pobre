// SÓLO DESARROLLO: sirve la PWA por http://localhost y reenvía /api al agente HTTPS confiando en su CA.
// Permite probar la interfaz en un navegador de escritorio sin instalar la CA. Escucha únicamente en 127.0.0.1.
import http from 'node:http'; import https from 'node:https'; import fs from 'node:fs'; import path from 'node:path';
const [,, dataDir, agentPort = '8443', port = '5199'] = process.argv;
if (!dataDir) { console.error('Uso: node tools/dev-server.mjs <BREPO_DATA> [puertoAgente] [puertoDev]'); process.exit(1); }
const ca = fs.readFileSync(path.join(dataDir, 'ca.crt'));
const WEB = path.resolve(import.meta.dirname, '..', 'web');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) {
    const headers = { ...req.headers, host: `localhost:${agentPort}` }; delete headers.origin; delete headers.referer;
    const p = https.request({ host: '127.0.0.1', servername: 'localhost', port: agentPort, path: req.url, method: req.method, headers, ca }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    p.on('error', () => { if (res.headersSent) res.destroy(); else res.writeHead(502).end(); }); req.pipe(p); return;
  }
  let f = path.normalize(path.join(WEB, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0])));
  if (!f.startsWith(WEB)) { res.writeHead(404).end(); return; }
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404).end(); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(d); });
}).listen(port, '127.0.0.1', () => console.log(`Dev UI: http://localhost:${port}  →  agente https://localhost:${agentPort}`));
