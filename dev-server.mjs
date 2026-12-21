import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import relatoriosHandler from './api/relatorios.js';
import contratosHandler from './api/contratos.js';
import rmrHandler from './api/rmr.js';
import faturamentoHandler from './api/faturamento.js';
import faturamentoSd2Handler from './api/faturamento-sd2.js';
import inadimplenciaHandler from './api/inadimplencia.js';
import executivosHandler from './api/executivos.js';
import rankingHandler from './api/ranking.js';
import backofficeHandler from './api/backoffice.js';
import resumoSemanalHandler from './api/resumo-semanal.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(root, '.env.local');

if (fs.existsSync(envPath)) {
  const rawEnv = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
  for (const line of rawEnv.split(/\r?\n/)) {
    const item = line.trim();
    if (!item || item.startsWith('#') || !item.includes('=')) continue;
    const position = item.indexOf('=');
    const key = item.slice(0, position).trim();
    const val = item.slice(position + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

const contentTypes = {
  '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml'
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const apiRoutes = {
    '/api/relatorios': relatoriosHandler,
    '/api/contratos': contratosHandler,
    '/api/rmr': rmrHandler,
    '/api/faturamento': faturamentoHandler,
    '/api/faturamento-sd2': faturamentoSd2Handler,
    '/api/inadimplencia': inadimplenciaHandler,
    '/api/executivos': executivosHandler,
    '/api/ranking': rankingHandler,
    '/api/backoffice': backofficeHandler,
    '/api/resumo-semanal': resumoSemanalHandler
  };
  if (apiRoutes[url.pathname]) {
    let rawBody = '';
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      rawBody = await new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
      });
    }
    let parsedBody = {};
    if (rawBody) {
      try { parsedBody = JSON.parse(rawBody); } catch { parsedBody = rawBody; }
    }
    const reqLike = { method: req.method, headers: req.headers, query: Object.fromEntries(url.searchParams), body: parsedBody };
    const resLike = {
      code: 200, headers: {},
      setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.code = code; return this; },
      json(body) { res.writeHead(this.code, { 'Content-Type': 'application/json; charset=utf-8', ...this.headers }); res.end(JSON.stringify(body)); }
    };
    return apiRoutes[url.pathname](reqLike, resLike);
  }

  const target = path.normalize(path.join(root, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!target.startsWith(root) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    if (!path.extname(url.pathname) && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/assets/')) {
      const indexFile = path.join(root, 'index.html');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(indexFile).pipe(res);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404 Not Found');
  }
  res.writeHead(200, { 'Content-Type': contentTypes[path.extname(target).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(target).pipe(res);
});

const port = Number(process.env.PORT || 4173);
server.listen(port, '127.0.0.1', () => console.log(`Farol local: http://127.0.0.1:${port}`));
