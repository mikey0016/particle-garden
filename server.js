'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('./lib/db');
const { Hub } = require('./lib/hub');
const L = require('./lib/logic');

const ROOT = __dirname;
const DATA_DIR = process.env.GARDEN_DATA ? path.resolve(process.env.GARDEN_DATA) : path.join(ROOT, 'data');
const CONFIG = {
  dataDir: DATA_DIR,
  uploadsDir: path.join(DATA_DIR, 'uploads'),
  roundMs: Math.max(500, Number(process.env.GARDEN_ROUND_MS) || 24 * 3600 * 1000),
  orderDueMs: Math.max(1000, Number(process.env.GARDEN_ORDER_DUE_MS) || 6 * 3600 * 1000)
};
const PORT = Number(process.env.PORT) || 9174;
const HOST = process.env.HOST || '0.0.0.0';

const db = openDb(DATA_DIR);
const hub = new Hub();

if (process.env.ADMIN_USER && process.env.ADMIN_PASS) {
  try { L.ensureAdmin(db, process.env.ADMIN_USER, process.env.ADMIN_PASS); }
  catch (e) { console.error('Admin yaratilmadi:', e.message); }
}

// ---------- static files (strict allowlist: never expose DB, uploads, server code) ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.gif': 'image/gif', '.mp4': 'video/mp4'
};
const STATIC_ROUTES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/admin.html': 'admin.html',
  '/viewer.html': 'viewer.html',
  '/profile/': 'profile/index.html',
  '/profile/index.html': 'profile/index.html',
  '/profile/profile.js': 'profile/profile.js',
  '/config.js': 'config.js',
  '/social.css': 'social.css',
  '/social.js': 'social.js',
  '/app.js': 'app.js',
  '/engine.js': 'engine.js',
  '/admin.css': 'admin.css',
  '/admin.js': 'admin.js'
};
const STATIC_PREFIXES = ['/img/', '/classic/', '/ascii/', '/3d/', '/particles/', '/custom/'];

function serveStatic(req, res, pathname) {
  let rel = STATIC_ROUTES[pathname] || null;
  if (!rel) {
    if (!STATIC_PREFIXES.some(p => pathname.startsWith(p))) return false;
    let decoded;
    try { decoded = decodeURIComponent(pathname); } catch { return false; }
    if (decoded.includes('..') || decoded.includes('\\') || /\/\./.test(decoded)) return false;
    rel = decoded.replace(/^\/+/, '');
  }
  const full = path.resolve(ROOT, rel);
  if (!full.startsWith(ROOT + path.sep)) return false;
  let stat;
  try { stat = fs.statSync(full); } catch { return false; }
  if (!stat.isFile()) return false;
  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const isAsset = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext) && !rel.endsWith('.html');
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': isAsset ? 'public, max-age=86400' : 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(full).pipe(res);
  return true;
}

// ---------- helpers ----------
function corsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const limit = 12 * 1024 * 1024;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(new L.HttpError(413, 'So‘rov hajmi juda katta.')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new L.HttpError(400, 'Noto‘g‘ri JSON.')); }
    });
    req.on('error', reject);
  });
}

function getToken(req, url, body) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  if (url && url.searchParams.get('token')) return url.searchParams.get('token');
  if (body && typeof body.token === 'string') return body.token;
  return '';
}

function getUser(req, url, body) {
  return L.getUserByToken(db, getToken(req, url, body));
}

function requireUser(req, url, body) {
  const user = getUser(req, url, body);
  if (!user) throw new L.HttpError(401, 'Avval hisobingizga kiring.');
  return user;
}

function requireAdmin(req, url, body) {
  const user = requireUser(req, url, body);
  if (user.role !== 'admin') throw new L.HttpError(403, 'Bu amal faqat admin uchun.');
  return user;
}

const authHits = new Map();
function rateLimit(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const rec = authHits.get(ip);
  if (!rec || rec.reset < now) { authHits.set(ip, { count: 1, reset: now + 60_000 }); return; }
  rec.count++;
  if (rec.count > 60) throw new L.HttpError(429, 'Juda ko‘p urinish. Birozdan so‘ng qayta urinib ko‘ring.');
}

// ---------- SSE ----------
function handleEvents(req, res, url) {
  const user = getUser(req, url, null);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 2000\n\n');
  hub.add(res, user);
  res.write(`event: hello\ndata: ${JSON.stringify({ now: Date.now(), userId: user ? user.id : null })}\n\n`);
  req.on('close', () => hub.remove(res));
  req.on('error', () => hub.remove(res));
}

// ---------- API ----------
async function handleApi(req, res, url) {
  const method = req.method || 'GET';
  const p = url.pathname.replace(/^\/api\/?/, '');
  let body = {};
  if (method === 'POST' || method === 'PUT' || method === 'PATCH') body = await readBody(req);

  // --- public ---
  if (method === 'GET' && p === 'health') return sendJson(res, 200, { ok: true, now: Date.now() });

  if (method === 'POST' && p === 'register') {
    rateLimit(req);
    const r = L.registerUser(db, hub, body);
    const user = L.getUserByToken(db, r.token);
    return sendJson(res, 200, { ok: true, token: r.token, name: user.username, user: L.publicUser(user), state: L.buildState(db, user) });
  }
  if (method === 'POST' && p === 'login') {
    rateLimit(req);
    const r = L.loginUser(db, body);
    const user = L.getUserByToken(db, r.token);
    return sendJson(res, 200, { ok: true, token: r.token, name: user.username, user: L.publicUser(user), state: L.buildState(db, user) });
  }
  if (method === 'POST' && p === 'logout') {
    L.destroySession(db, getToken(req, url, body));
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && p === 'events') return handleEvents(req, res, url);

  if (method === 'GET' && p === 'state') {
    L.finalizeDueRounds(db, hub, CONFIG);
    const user = getUser(req, url, null);
    return sendJson(res, 200, L.buildState(db, user));
  }

  if (method === 'GET' && p === 'comments') {
    const user = getUser(req, url, null);
    const rows = L.listComments(db, user, url.searchParams.get('scene') || '', url.searchParams.get('before'));
    return sendJson(res, 200, rows);
  }

  const sceneFile = /^scene-(image|thumb)\/([a-zA-Z0-9_-]+)$/.exec(p);
  if (method === 'GET' && sceneFile) {
    const f = L.getSceneFile(db, CONFIG, sceneFile[2], sceneFile[1] === 'thumb' ? 'thumb' : 'image');
    const stat = fs.statSync(f.full);
    res.writeHead(200, { 'Content-Type': f.mime, 'Content-Length': stat.size, 'Cache-Control': 'public, max-age=3600' });
    return fs.createReadStream(f.full).pipe(res);
  }
  const sceneMeta = /^scene\/([a-zA-Z0-9_-]+)$/.exec(p);
  if (method === 'GET' && sceneMeta) {
    const scene = L.getScene(db, sceneMeta[1]);
    if (!scene) throw new L.HttpError(404, 'Sahna topilmadi.');
    return sendJson(res, 200, { scene });
  }
  const nameHistory = p === 'names/history';
  if (method === 'GET' && nameHistory) {
    return sendJson(res, 200, L.getHistory(db, url.searchParams.get('objKey') || ''));
  }

  // --- authenticated: personal data ---
  if (method === 'POST' && p === 'import-local') {
    const user = requireUser(req, url, body);
    const r = L.importLocalData(db, user, body);
    return sendJson(res, 200, { ok: true, ...r, state: L.buildState(db, user) });
  }
  if (method === 'POST' && p === 'rate') {
    const user = requireUser(req, url, body);
    return sendJson(res, 200, L.rateScene(db, hub, user, body.scene, body.stars));
  }
  if (method === 'POST' && p === 'saved/toggle') {
    const user = requireUser(req, url, body);
    return sendJson(res, 200, L.toggleSaved(db, user, body.scene));
  }
  if (method === 'POST' && p === 'comments') {
    const user = requireUser(req, url, body);
    return sendJson(res, 200, L.postComment(db, hub, user, body.scene, body.body));
  }
  const delComment = /^comments\/(\d+)$/.exec(p);
  if (method === 'DELETE' && delComment) {
    const user = requireUser(req, url, body);
    return sendJson(res, 200, L.deleteComment(db, hub, user, delComment[1]));
  }
  if (method === 'POST' && p === 'names/propose') {
    const user = requireUser(req, url, body);
    return sendJson(res, 200, L.proposeName(db, hub, CONFIG, user, body.objKey, body.name));
  }
  if (method === 'POST' && p === 'names/vote') {
    const user = requireUser(req, url, body);
    return sendJson(res, 200, L.voteName(db, hub, CONFIG, user, body.proposalId));
  }
  if (method === 'GET' && p === 'profile') {
    const user = requireUser(req, url, null);
    return sendJson(res, 200, L.getProfile(db, user));
  }
  if (method === 'POST' && p === 'profile') {
    const user = requireUser(req, url, body);
    const token = getToken(req, url, body);
    L.updateProfile(db, user, token, body);
    const fresh = L.getUserByToken(db, token);
    return sendJson(res, 200, { ok: true, user: L.publicUser(fresh) });
  }
  if (method === 'POST' && p === 'notifications/read') {
    const user = requireUser(req, url, body);
    return sendJson(res, 200, L.markNotificationsRead(db, hub, user, { id: body.id, all: !!body.all }));
  }
  if (method === 'POST' && p === 'orders') {
    const user = requireUser(req, url, body);
    return sendJson(res, 200, L.createOrder(db, hub, CONFIG, user, body));
  }
  const orderFile = /^orders\/(\d+)\/file$/.exec(p);
  if (method === 'GET' && orderFile) {
    const user = requireUser(req, url, null);
    const f = L.getOrderFile(db, CONFIG, user, orderFile[1], url.searchParams.get('kind') === 'result' ? 'result' : 'source');
    const stat = fs.statSync(f.full);
    res.writeHead(200, {
      'Content-Type': f.mime,
      'Content-Length': stat.size,
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline'
    });
    return fs.createReadStream(f.full).pipe(res);
  }

  // --- admin ---
  if (p.startsWith('admin/')) {
    const admin = requireAdmin(req, url, body);
    if (method === 'GET' && p === 'admin/overview') {
      L.finalizeDueRounds(db, hub, CONFIG);
      return sendJson(res, 200, L.adminOverview(db, CONFIG));
    }
    const roleRoute = /^admin\/users\/(\d+)\/role$/.exec(p);
    if (method === 'POST' && roleRoute) return sendJson(res, 200, L.adminSetRole(db, hub, admin, roleRoute[1], body.role));
    if (method === 'POST' && p === 'admin/ratings/delete') return sendJson(res, 200, L.adminDeleteRating(db, hub, admin, body.userId, body.scene));
    const resolveRoute = /^admin\/rounds\/(\d+)\/resolve$/.exec(p);
    if (method === 'POST' && resolveRoute) {
      return sendJson(res, 200, L.resolveTiedRound(db, hub, CONFIG, admin, resolveRoute[1], body.proposalId));
    }
    if (method === 'POST' && p === 'admin/names/set') return sendJson(res, 200, L.adminSetName(db, hub, admin, body.objKey, body.name));
    const orderRoute = /^admin\/orders\/(\d+)$/.exec(p);
    if (method === 'POST' && orderRoute) return sendJson(res, 200, L.adminUpdateOrder(db, hub, CONFIG, admin, orderRoute[1], body));
    if (method === 'POST' && p === 'admin/scenes') return sendJson(res, 200, L.publishScene(db, hub, CONFIG, admin, body));
    const sceneDel = /^admin\/scenes\/([a-zA-Z0-9_-]+)$/.exec(p);
    if (method === 'DELETE' && sceneDel) return sendJson(res, 200, L.deleteScene(db, hub, CONFIG, admin, sceneDel[1]));
    if (method === 'POST' && p === 'admin/notify') return sendJson(res, 200, L.adminBroadcast(db, hub, admin, body));
    if (method === 'GET' && p === 'admin/backup') {
      const tmp = path.join(DATA_DIR, `backup-${Date.now()}.db`);
      try {
        db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
        const data = fs.readFileSync(tmp);
        L.audit(db, admin.id, 'backup', 'database', { bytes: data.length });
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': data.length,
          'Content-Disposition': 'attachment; filename="garden-backup.db"'
        });
        res.end(data);
      } finally { try { fs.unlinkSync(tmp); } catch {} }
      return;
    }
  }

  throw new L.HttpError(404, 'Topilmadi.');
}

const server = http.createServer(async (req, res) => {
  corsHeaders(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch { return sendJson(res, 400, { error: 'Noto‘g‘ri so‘rov.' }); }

  try {
    if (url.pathname === '/profile') {
      res.writeHead(302, { Location: '/profile/' + url.search });
      return res.end();
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      if (!serveStatic(req, res, url.pathname)) sendJson(res, 404, { error: 'Sahifa topilmadi.' });
    } else {
      sendJson(res, 405, { error: 'Ruxsat etilmagan metod.' });
    }
  } catch (err) {
    if (res.headersSent) { try { res.end(); } catch {} return; }
    if (err instanceof L.HttpError) return sendJson(res, err.status, { error: err.message });
    console.error('[server error]', req.method, url.pathname, err);
    sendJson(res, 500, { error: 'Server xatosi. Qayta urinib ko‘ring.' });
  }
});

// Background jobs: auto-finalize expired rename rounds + SSE keep-alive.
const tickMs = Math.min(5000, Math.max(200, Math.floor(CONFIG.roundMs / 2)));
const roundTimer = setInterval(() => {
  try { L.finalizeDueRounds(db, hub, CONFIG); } catch (e) { console.error('round finalize xatosi:', e.message); }
}, tickMs);
const pingTimer = setInterval(() => hub.ping(), 25000);
roundTimer.unref?.();

function shutdown() {
  clearInterval(roundTimer); clearInterval(pingTimer);
  hub.closeAll();
  server.close(() => { try { db.close(); } catch {} process.exit(0); });
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Zarralar bog‘i server: http://127.0.0.1:${PORT} (data: ${DATA_DIR})`);
  });
}

module.exports = { server, db, hub, CONFIG, PORT };
