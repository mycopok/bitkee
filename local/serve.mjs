// Local server for BitKeys. Zero dependencies, Node only.
//
//   node local/serve.mjs [--open] [--port 4780]
//
// Two jobs:
//   1. serve the built site (the dashboard) from ../build
//   2. run the native GPU engine (local/gpu/engine.py, OpenCL) and relay its events to the page
//
// It listens on 127.0.0.1 only. The engine API additionally requires a random per-start token
// that only a page served by this server can read, so other web pages cannot drive the GPU.
//
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { exec, spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const PORT = portArg >= 0 ? Number(args[portArg + 1]) : 4780;
const HOST = '127.0.0.1';
const LOCAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(LOCAL_DIR, '..', 'build');
const URL_BASE = `http://${HOST}:${PORT}/`;
const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://${HOST}:${PORT}`, `http://localhost:${PORT}`]);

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

// ───────────────────────── native GPU engine ─────────────────────────

const TOKEN = randomBytes(24).toString('hex');
const ENGINE_SCRIPT = path.join(LOCAL_DIR, 'gpu', 'engine.py');
const PYTHON = process.env.BITKEE_PYTHON || path.join(
  LOCAL_DIR, '.venv', process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python');
const engineInstalled = () => existsSync(PYTHON) && existsSync(ENGINE_SCRIPT);

const clients = new Set();        // open SSE responses
let engine = null;                // { proc, device, searching }
let idleTimer = null;

const broadcast = (ev) => {
  const line = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) res.write(line);
};

function startEngine() {
  if (engine) return engine;
  const proc = spawn(PYTHON, ['-W', 'ignore', ENGINE_SCRIPT], {
    cwd: path.dirname(ENGINE_SCRIPT),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const me = { proc, device: null, searching: false };
  engine = me;
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.ev === 'ready') { me.device = ev.device; console.log(`GPU engine ready: ${ev.device} (${ev.backend})`); }
      if (ev.ev === 'stopped') me.searching = false;
      if (ev.ev === 'error') console.log(`GPU engine: ${ev.msg}`);
      if (ev.ev === 'found') {
        me.searching = false;
        console.log('\n*** KEY FOUND. Saved to found\\found.txt ***\n');
      }
      broadcast(ev);
    }
  });
  let errTail = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => { errTail = (errTail + chunk).slice(-2000); });
  proc.on('exit', (code) => {
    if (engine === me) engine = null;
    if (code) {
      const msg = `GPU engine exited (code ${code})${errTail ? ': ' + errTail.trim().split('\n').pop() : ''}`;
      console.log(msg);
      broadcast({ ev: 'error', msg });
    }
  });
  proc.on('error', (e) => {
    if (engine === me) engine = null;
    broadcast({ ev: 'error', msg: `GPU engine could not start: ${e.message}` });
  });
  return me;
}

const sendEngine = (cmd) => {
  if (engine && engine.proc.stdin.writable) engine.proc.stdin.write(JSON.stringify(cmd) + '\n');
};

// Nobody is watching the dashboard: do not keep the GPU at full load in the background.
function scheduleIdleStop() {
  clearTimeout(idleTimer);
  if (clients.size > 0) return;
  idleTimer = setTimeout(() => {
    if (clients.size === 0 && engine && engine.searching) {
      console.log('Dashboard closed: GPU search stopped.');
      engine.searching = false;
      sendEngine({ cmd: 'stop' });
    }
  }, 5000);
}

const tokenOk = (value) => {
  const a = Buffer.from(String(value || ''));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
};

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

const readBody = (req) => new Promise((resolve, reject) => {
  let data = '';
  req.setEncoding('utf8');
  req.on('data', (c) => { data += c; if (data.length > 4096) { reject(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});

const HEX = /^[0-9a-fA-F]{1,64}$/;
const ADDRESS = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;

async function handleApi(req, res, url) {
  // Same-site only: right Host (blocks DNS rebinding) and, when present, right Origin.
  if (!ALLOWED_HOSTS.has(req.headers.host) || (req.headers.origin && !ALLOWED_ORIGINS.has(req.headers.origin))) {
    return json(res, 403, { error: 'forbidden' });
  }

  if (url.pathname === '/api/engine' && req.method === 'GET') {
    return json(res, 200, { installed: engineInstalled(), token: TOKEN, device: engine?.device || null });
  }

  if (url.pathname === '/api/engine/events' && req.method === 'GET') {
    if (!tokenOk(url.searchParams.get('token'))) return json(res, 403, { error: 'bad token' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    clients.add(res);
    clearTimeout(idleTimer);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); scheduleIdleStop(); });
    return;
  }

  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!tokenOk(req.headers['x-bitkee-token'])) return json(res, 403, { error: 'bad token' });
  let body;
  try { body = await readBody(req); } catch { return json(res, 400, { error: 'bad json' }); }

  if (url.pathname === '/api/engine/start') {
    if (!engineInstalled()) return json(res, 409, { error: 'engine not installed' });
    const { target, start, end, mode } = body;
    const throttle = Math.max(0, Math.min(2000, Number(body.throttle) || 0));
    if (!ADDRESS.test(String(target)) || !HEX.test(String(start)) || !HEX.test(String(end)) ||
        !['sequential', 'random'].includes(mode)) {
      return json(res, 400, { error: 'bad parameters' });
    }
    const e = startEngine();
    e.searching = true;
    sendEngine({ cmd: 'start', target, start, end, mode, throttle });
    console.log(`GPU search started: ${target} (${mode})`);
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/api/engine/stop') {
    if (engine) { engine.searching = false; sendEngine({ cmd: 'stop' }); }
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/api/engine/throttle') {
    sendEngine({ cmd: 'throttle', ms: Math.max(0, Math.min(2000, Number(body.ms) || 0)) });
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: 'not found' });
}

// ───────────────────────── static site ─────────────────────────

const openBrowser = () => {
  if (!args.includes('--open')) return;
  const cmd = process.platform === 'win32' ? `start "" "${URL_BASE}"`
    : process.platform === 'darwin' ? `open "${URL_BASE}"` : `xdg-open "${URL_BASE}"`;
  exec(cmd, () => {});
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, URL_BASE);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    const urlPath = decodeURIComponent(url.pathname);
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
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Server error');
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

const shutdown = () => {
  if (engine) { try { engine.proc.kill(); } catch {} }
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
process.on('exit', () => { if (engine) { try { engine.proc.kill(); } catch {} } });

server.listen(PORT, HOST, async () => {
  const ok = await stat(path.join(ROOT, 'index.html')).catch(() => null);
  if (!ok) {
    console.error('The build folder is missing. Run local\\build.bat first.');
    process.exit(1);
  }
  console.log(`BitKeys is running: ${URL_BASE}`);
  console.log('Local only (127.0.0.1). Close this window to stop.');
  console.log(engineInstalled()
    ? 'GPU engine: native OpenCL (starts on the first GPU search).'
    : 'GPU engine: not installed, the dashboard falls back to WebGPU. Run local\\setup-gpu.bat to install it.');
  openBrowser();
});
