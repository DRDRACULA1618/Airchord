import { createReadStream } from 'node:fs';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { createProjects } from './projects.js';
import { HttpError, sendJson } from './http.js';

const appDir = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST || '0.0.0.0';
const secureCookies = process.env.AIRCHORD_SECURE_COOKIES === undefined
  ? process.env.NODE_ENV === 'production'
  : process.env.AIRCHORD_SECURE_COOKIES !== 'false';
const publicOrigin = process.env.AIRCHORD_ORIGIN ? parseOrigin(process.env.AIRCHORD_ORIGIN) : null;
const dataDir = resolve(process.env.AIRCHORD_DATA_DIR || join(appDir, '.data'));

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function parseOrigin(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('AIRCHORD_ORIGIN doit contenir uniquement le protocole et le domaine.');
  }
  return url.origin;
}

function requestPath(req) {
  const target = req.url;
  const rawPath = target?.split('?')[0];
  if (!rawPath?.startsWith('/') || rawPath.startsWith('//') || /%2f|%5c|[\\#]/i.test(rawPath)) {
    throw new HttpError(400, 'Adresse de requête invalide.');
  }
  let pathname;
  try {
    pathname = decodeURIComponent(rawPath);
  } catch {
    throw new HttpError(400, 'Adresse de requête invalide.');
  }
  if (pathname.includes('\0') || pathname.split('/').some(part => part === '..' || part === '.')) {
    throw new HttpError(400, 'Adresse de requête invalide.');
  }
  return { url: new URL(target, 'http://airchord.invalid'), pathname };
}

function checkApiOrigin(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const scheme = secureCookies || req.socket.encrypted ? 'https' : 'http';
  let origin = publicOrigin;
  if (!origin && req.headers.host) {
    try {
      origin = parseOrigin(`${scheme}://${req.headers.host}`);
    } catch {
      throw new HttpError(400, 'Hôte de requête invalide.');
    }
  }
  if (!origin || req.headers.origin !== origin) {
    throw new HttpError(403, 'Origine de la requête non autorisée.');
  }
}

const distDir = await realpath(join(appDir, 'dist')).catch(() => {
  throw new Error('Le site compilé est introuvable. Lancez npm run build avant npm start.');
});
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(dataDir, 'airchord.sqlite'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
const auth = await createAuth(db, { setupToken: process.env.AIRCHORD_SETUP_TOKEN, secureCookies });
const projects = await createProjects(db, { dataDir });

async function serveSite(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    throw new HttpError(405, 'Méthode non autorisée.');
  }
  if (pathname.split('/').some(part => part.startsWith('.'))) {
    throw new HttpError(404, 'Page introuvable.');
  }

  let file;
  let details;
  try {
    file = await realpath(join(distDir, pathname === '/' ? 'index.html' : pathname.slice(1)));
    if (!file.startsWith(`${distDir}${sep}`)) throw new HttpError(404, 'Page introuvable.');
    details = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new HttpError(404, 'Page introuvable.');
    throw error;
  }
  if (!details.isFile()) throw new HttpError(404, 'Page introuvable.');

  const immutable = /^\/assets\/.+-[\w-]{8}\.[\w]+$/.test(pathname);
  res.writeHead(200, {
    'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream',
    'Content-Length': details.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else await pipeline(createReadStream(file), res);
}

async function dispatch(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const { url, pathname } = requestPath(req);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
      checkApiOrigin(req);
      if (await auth.handle(req, res, url)) return;
      if (await projects.handle(req, res, url, await auth.getUser(req))) return;
      throw new HttpError(404, 'Route API introuvable.');
    }
    await serveSite(req, res, pathname);
  } catch (error) {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message, code: error.code });
      return;
    }
    console.error(error);
    sendJson(res, 500, { error: 'Une erreur interne est survenue.' });
  }
}

const server = createServer(dispatch);
server.listen(port, host, () => {
  console.log(`Airchord écoute sur ${host}:${server.address().port}.`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(() => db.close());
    setTimeout(() => server.closeAllConnections(), 8_000).unref();
  });
}
