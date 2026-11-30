// Local static server for the built app. Zero dependencies, Node only.
// Listens on 127.0.0.1 only: the site is not reachable from the network.
//
//   node local/serve.mjs [--open] [--port 4780]
//
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const PORT = portArg >= 0 ? Number(args[portArg + 1]) : 4780;
const HOST = '127.0.0.1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build');
const URL_BASE = `http://${HOST}:${PORT}/`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
};

const openBrowser = () => {
  if (!args.includes('--open')) return;
  const cmd = process.platform === 'win32' ? `start "" "${URL_BASE}"`
    : process.platform === 'darwin' ? `open "${URL_BASE}"` : `xdg-open "${URL_BASE}"`;
  exec(cmd, () => {});
};

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    const urlPath = decodeURIComponent(new URL(req.url, URL_BASE).pathname);
    let file = path.resolve(ROOT, '.' + urlPath);
    // never serve anything outside the build folder
    if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
      res.writeHead(403).end();
      return;
    }
    let info = await stat(file).catch(() => null);
    if (info?.isDirectory()) {
      file = path.join(file, 'index.html');
      info = await stat(file).catch(() => null);
    }
    if (!info?.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Server error');
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    // Already running in another window: just open the site.
    console.log(`BitKeys is already running: ${URL_BASE}`);
    openBrowser();
    setTimeout(() => process.exit(0), 500);
    return;
  }
  console.error(e.message);
  process.exit(1);
});

server.listen(PORT, HOST, async () => {
  const ok = await stat(path.join(ROOT, 'index.html')).catch(() => null);
  if (!ok) {
    console.error('The build folder is missing. Run local\\build.bat first.');
    process.exit(1);
  }
  console.log(`BitKeys is running: ${URL_BASE}`);
  console.log('Local only (127.0.0.1). Close this window to stop.');
  openBrowser();
});
