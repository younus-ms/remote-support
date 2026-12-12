'use strict';
/*
 * server.js - RemoteSupport relay server.
 *
 * One HTTP server serves the web consoles (technician + admin) and the
 * WebSocket endpoint that carries the remote-desktop traffic. Run it on a
 * machine both sides can reach: localhost for a demo, or a server / VPN
 * endpoint for real support work.
 *
 *   node server/server.js --port 4100 --host 0.0.0.0
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');

const { attach } = require('./ws');
const { Store, id } = require('./store');
const { EventLog } = require('./logging');
const { hashPassword, verifyPassword, TokenRegistry } = require('./auth');
const { SessionManager, normalizeCode } = require('./sessions');
const { CardService } = require('./cards');
const i18n = require('./i18n');

// ---------------------------------------------------------------- arguments
function parseArgs(argv) {
  const out = { port: 4100, host: '0.0.0.0', dataDir: path.join(__dirname, '..', 'data') };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--host') out.host = argv[++i];
    else if (a === '--data') out.dataDir = path.resolve(argv[++i]);
  }
  return out;
}

const ARGS = parseArgs(process.argv.slice(2));
const ROOT = path.join(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const DATA_DIR = ARGS.dataDir;
const LOG_DIR = path.join(DATA_DIR, 'logs');

const store = new Store(path.join(DATA_DIR, 'db.json'));
const log = new EventLog(LOG_DIR);
const tokens = new TokenRegistry();
const cards = new CardService({ store, log, keyPath: path.join(DATA_DIR, 'keys', 'remotesupport.key') });

// ------------------------------------------------------------------ bootstrap
function bootstrap() {
  if (store.data.accounts.length) return null;
  const adminPass = crypto.randomBytes(9).toString('base64url');
  const techPass = crypto.randomBytes(9).toString('base64url');
  store.addAccount({
    username: 'admin',
    password: hashPassword(adminPass),
    name: 'Administrator',
    role: 'admin',
    balance: 0,
  });
  store.addAccount({
    username: 'tech1',
    password: hashPassword(techPass),
    name: 'الفني / Technician 1',
    role: 'tech',
    balance: 100,
  });
  const info = [
    'RemoteSupport - first run credentials',
    '=====================================',
    'Admin  : admin / ' + adminPass,
    'Tech   : tech1 / ' + techPass,
    '',
    'Change these passwords from the admin console after signing in.',
    'Generated ' + new Date().toISOString(),
  ].join('\n');
  const file = path.join(DATA_DIR, 'FIRST-RUN-CREDENTIALS.txt');
  fs.writeFileSync(file, info, { mode: 0o600 });
  log.write('system.bootstrap', { actor: 'system', detail: { admin: 'admin', tech: 'tech1' } });
  return { adminPass, techPass, file };
}

const firstRun = bootstrap();

// ------------------------------------------------------------------- helpers
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; " +
      "script-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  );
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  securityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('bad-json'));
      }
    });
    req.on('error', reject);
  });
}

// Simple fixed-window rate limiter for HTTP endpoints.
const httpHits = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const rec = httpHits.get(key);
  if (!rec || now > rec.reset) {
    httpHits.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  rec.count += 1;
  if (rec.count > max) return false;
  return true;
}

function clientIp(req) {
  const addr = req.socket.remoteAddress || '';
  return addr.replace(/^::ffff:/, '').replace(/^::1$/, '127.0.0.1');
}

function lang(req) {
  const url = new URL(req.url, 'http://x');
  const q = url.searchParams.get('lang');
  if (q === 'en' || q === 'ar') return q;
  return store.settings.defaultLang === 'en' ? 'en' : 'ar';
}

function fail(res, code, status = 400, extra = {}) {
  const t = i18n.t(code, store.settings.defaultLang);
  return json(res, status, { ok: false, error: code, message: t.message, messages: t.messages, ...extra });
}

function authAccount(req, { role } = {}) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const rec = tokens.check(token);
  if (!rec) return null;
  if (role && rec.role !== role) return null;
  const acc = store.accountById(rec.accountId);
  if (!acc || !acc.active) return null;
  acc._token = token;
  return acc;
}

// ------------------------------------------------------------------ sessions
const sessions = new SessionManager({
  store,
  log,
  i18n,
  onSessionEnd: () => {},
});

// --------------------------------------------------------------- HTTP routes
async function handleApi(req, res, url) {
  const p = url.pathname;

  if (p === '/api/health') {
    return json(res, 200, { ok: true, name: store.settings.serverName, time: new Date().toISOString() });
  }

  // ---- login
  if (p === '/api/auth/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (!rateLimit('login:' + ip, 20, 60_000)) return fail(res, 'too-many-attempts', 429);
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const acc = store.findAccountByUser(username);
    if (!acc) {
      log.write('auth.login_failed', { severity: 'warn', actor: username, ip, detail: { reason: 'no-account' } });
      return fail(res, 'bad-credentials', 401);
    }
    if (acc.lockedUntil && acc.lockedUntil > Date.now()) {
      return fail(res, 'account-locked', 423);
    }
    if (!verifyPassword(password, acc.passwordHash)) {
      acc.failedLogins = (acc.failedLogins || 0) + 1;
      const max = 5;
      if (acc.failedLogins >= max) {
        acc.lockedUntil = Date.now() + 15 * 60_000;
        acc.failedLogins = 0;
        log.write('auth.account_locked', { severity: 'error', actor: username, ip, account: acc.id });
      }
      store.save();
      log.write('auth.login_failed', { severity: 'warn', actor: username, ip, detail: { reason: 'bad-password' } });
      return fail(res, 'bad-credentials', 401);
    }
    acc.failedLogins = 0;
    acc.lockedUntil = null;
    acc.lastLoginAt = new Date().toISOString();
    store.save();
    const idle = acc.role === 'admin' ? store.settings.adminIdleMinutes : store.settings.techIdleMinutes;
    const token = tokens.issue(acc, { idleMinutes: idle, absoluteMinutes: 720 });
    log.write('auth.login', { actor: acc.username, ip, account: acc.id, detail: { role: acc.role } });
    return json(res, 200, {
      ok: true,
      token,
      account: {
        id: acc.id,
        username: acc.username,
        name: acc.name,
        role: acc.role,
        balance: acc.balance,
        ratePerMinute: acc.ratePerMinute,
        currency: store.settings.currency,
      },
      settings: publicSettings(),
    });
  }

  if (p === '/api/auth/logout' && req.method === 'POST') {
    const header = req.headers.authorization || '';
    if (header.startsWith('Bearer ')) tokens.revoke(header.slice(7));
    return json(res, 200, { ok: true });
  }

  // ---- everything below needs a token
  const acc = authAccount(req);
  if (!acc) return fail(res, 'unauthorized', 401);
  const isAdmin = acc.role === 'admin';

  if (p === '/api/me') {
    return json(res, 200, {
      ok: true,
      account: {
        id: acc.id,
        username: acc.username,
        name: acc.name,
        role: acc.role,
        balance: acc.balance,
        ratePerMinute: acc.ratePerMinute,
        currency: store.settings.currency,
      },
      settings: publicSettings(),
    });
  }

  if (p === '/api/settings' && req.method === 'GET') {
    return json(res, 200, { ok: true, settings: isAdmin ? store.settings : publicSettings() });
  }

  if (p === '/api/settings' && req.method === 'POST') {
    if (!isAdmin) return fail(res, 'unauthorized', 403);
    const body = await readBody(req);
    const s = store.settings;
    const num = (v, min, max, cur) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < min || n > max) return cur;
      return n;
    };
    if (body.defaultLang === 'ar' || body.defaultLang === 'en') s.defaultLang = body.defaultLang;
    if (typeof body.currency === 'string' && body.currency.length <= 8) s.currency = body.currency;
    s.ratePerMinute = num(body.ratePerMinute, 0, 10000, s.ratePerMinute);
    s.tickSeconds = num(body.tickSeconds, 5, 3600, s.tickSeconds);
    s.requestTimeoutSec = num(body.requestTimeoutSec, 5, 300, s.requestTimeoutSec);
    s.sessionIdleTimeoutSec = num(body.sessionIdleTimeoutSec, 30, 86400, s.sessionIdleTimeoutSec);
    s.maxCodeAttempts = num(body.maxCodeAttempts, 1, 100, s.maxCodeAttempts);
    s.codeBlockMinutes = num(body.codeBlockMinutes, 1, 1440, s.codeBlockMinutes);
    s.frameFps = num(body.frameFps, 1, 30, s.frameFps);
    s.maxFrameWidth = num(body.maxFrameWidth, 320, 3840, s.maxFrameWidth);
    s.allowClipboard = body.allowClipboard !== false;
    s.allowFileTransfer = body.allowFileTransfer !== false;
    store.save();
    log.write('admin.settings_changed', {
      actor: acc.username,
      account: acc.id,
      ip: clientIp(req),
      detail: { keys: Object.keys(body) },
    });
    return json(res, 200, { ok: true, settings: s });
  }

  // ---- sessions
  if (p === '/api/sessions/live') {
    return json(res, 200, { ok: true, sessions: isAdmin ? sessions.liveSessions() : [] });
  }

  if (p === '/api/sessions') {
    const list = store.data.sessions.slice().reverse();
    const filtered = isAdmin ? list : list.filter((s) => s.accountId === acc.id);
    return json(res, 200, { ok: true, total: filtered.length, sessions: filtered.slice(0, 200) });
  }

  // ---- accounts
  if (p === '/api/accounts' && req.method === 'GET') {
    if (!isAdmin) return fail(res, 'unauthorized', 403);
    return json(res, 200, {
      ok: true,
      accounts: store.data.accounts.map((a) => ({
        id: a.id,
        username: a.username,
        name: a.name,
        role: a.role,
        balance: a.balance,
        ratePerMinute: a.ratePerMinute,
        active: a.active,
        createdAt: a.createdAt,
        lastLoginAt: a.lastLoginAt,
      })),
    });
  }

  if (p === '/api/accounts' && req.method === 'POST') {
    if (!isAdmin) return fail(res, 'unauthorized', 403);
    const body = await readBody(req);
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) return fail(res, 'invalid-input', 400, { field: 'username' });
    if (password.length < 8) return fail(res, 'invalid-input', 400, { field: 'password' });
    if (store.findAccountByUser(username)) return fail(res, 'invalid-input', 400, { field: 'username-exists' });
    const created = store.addAccount({
      username,
      password: hashPassword(password),
      name: String(body.name || username).slice(0, 80),
      role: body.role === 'admin' ? 'admin' : 'tech',
      balance: Number(body.balance) || 0,
      ratePerMinute: body.ratePerMinute == null ? store.settings.ratePerMinute : Number(body.ratePerMinute),
    });
    log.write('admin.account_created', {
      actor: acc.username,
      account: created.id,
      ip: clientIp(req),
      detail: { username, role: created.role, balance: created.balance },
    });
    return json(res, 200, { ok: true, account: { id: created.id, username: created.username } });
  }

  if (p.startsWith('/api/accounts/') && p.endsWith('/balance') && req.method === 'POST') {
    if (!isAdmin) return fail(res, 'unauthorized', 403);
    const targetId = p.split('/')[3];
    const target = store.accountById(targetId);
    if (!target) return fail(res, 'not-found', 404);
    const body = await readBody(req);
    const amount = Number(body.amount);
    if (!Number.isFinite(amount)) return fail(res, 'invalid-input', 400);
    target.balance = Math.round((target.balance + amount) * 100) / 100;
    if (target.balance < 0) target.balance = 0;
    store.save();
    log.write('admin.balance_adjust', {
      actor: acc.username,
      account: target.id,
      ip: clientIp(req),
      detail: { amount, balance: target.balance, note: String(body.note || '').slice(0, 200) },
    });
    return json(res, 200, { ok: true, balance: target.balance });
  }

  if (p.startsWith('/api/accounts/') && p.endsWith('/password') && req.method === 'POST') {
    const targetId = p.split('/')[3];
    const target = store.accountById(targetId);
    if (!target) return fail(res, 'not-found', 404);
    if (!isAdmin && target.id !== acc.id) return fail(res, 'unauthorized', 403);
    const body = await readBody(req);
    const password = String(body.password || '');
    if (password.length < 8) return fail(res, 'invalid-input', 400, { field: 'password' });
    target.passwordHash = hashPassword(password);
    store.save();
    tokens.revokeAccount(target.id);
    log.write('auth.password_changed', {
      actor: acc.username,
      account: target.id,
      ip: clientIp(req),
      detail: { byAdmin: isAdmin },
    });
    return json(res, 200, { ok: true });
  }

  // ---- invoices
  if (p === '/api/invoices') {
    const list = store.data.invoices.slice().reverse();
    const filtered = isAdmin ? list : list.filter((i) => i.accountId === acc.id);
    const total = filtered.reduce((s, i) => s + i.amount, 0);
    return json(res, 200, { ok: true, total: filtered.length, amount: Math.round(total * 100) / 100, invoices: filtered.slice(0, 300) });
  }

  // ---- cards
  if (p === '/api/cards/stats') {
    return json(res, 200, { ok: true, stats: isAdmin ? cards.stats() : null });
  }

  if (p === '/api/cards/batches' && isAdmin) {
    return json(res, 200, { ok: true, batches: store.data.batches.slice().reverse() });
  }

  if (p === '/api/cards/import' && req.method === 'POST') {
    if (!isAdmin) return fail(res, 'unauthorized', 403);
    const body = await readBody(req);
    const result = cards.importBatch(body.batch || body, acc.username);
    if (!result.ok) return fail(res, result.error, 400);
    return json(res, 200, result);
  }

  if (p === '/api/cards/redeem' && req.method === 'POST') {
    if (!rateLimit('redeem:' + acc.id, 20, 60_000)) return fail(res, 'too-many-attempts', 429);
    const body = await readBody(req);
    const result = cards.redeem(body.code, acc, clientIp(req));
    if (!result.ok) return fail(res, result.error, 400);
    return json(res, 200, result);
  }

  // ---- logs
  if (p === '/api/logs') {
    if (!isAdmin) return fail(res, 'unauthorized', 403);
    const q = url.searchParams;
    const result = log.query({
      from: q.get('from') || undefined,
      to: q.get('to') || undefined,
      event: q.get('event') || undefined,
      severity: q.get('severity') || undefined,
      search: q.get('search') || undefined,
      limit: Math.min(2000, Number(q.get('limit')) || 300),
      offset: Number(q.get('offset')) || 0,
    });
    return json(res, 200, { ok: true, ...result });
  }

  if (p === '/api/logs/verify') {
    if (!isAdmin) return fail(res, 'unauthorized', 403);
    return json(res, 200, { ok: true, chain: log.verifyChain() });
  }

  if (p === '/api/logs/export.jsonl' || p === '/api/logs/export.csv') {
    if (!isAdmin) return fail(res, 'unauthorized', 403);
    const q = url.searchParams;
    const result = log.query({
      from: q.get('from') || undefined,
      to: q.get('to') || undefined,
      event: q.get('event') || undefined,
      severity: q.get('severity') || undefined,
      search: q.get('search') || undefined,
      limit: 100000,
    });
    const isCsv = p.endsWith('.csv');
    const body = isCsv ? log.toCSV(result.items) : result.items.map((i) => JSON.stringify(i)).join('\n') + '\n';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    securityHeaders(res);
    res.writeHead(200, {
      'Content-Type': isCsv ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="remotesupport-logs-${stamp}.${isCsv ? 'csv' : 'jsonl'}"`,
      'Cache-Control': 'no-store',
    });
    res.end(isCsv ? '\ufeff' + body : body);
    log.write('admin.logs_exported', {
      actor: acc.username,
      account: acc.id,
      ip: clientIp(req),
      detail: { format: isCsv ? 'csv' : 'jsonl', count: result.items.length },
    });
    return;
  }

  return fail(res, 'not-found', 404);
}

function publicSettings() {
  return {
    serverName: store.settings.serverName,
    defaultLang: store.settings.defaultLang,
    currency: store.settings.currency,
    ratePerMinute: store.settings.ratePerMinute,
    frameFps: store.settings.frameFps,
    maxFrameWidth: store.settings.maxFrameWidth,
    allowClipboard: store.settings.allowClipboard,
    allowFileTransfer: store.settings.allowFileTransfer,
    requestTimeoutSec: store.settings.requestTimeoutSec,
  };
}

function serveStatic(req, res, url) {
  let rel = url.pathname === '/' ? '/admin.html' : url.pathname;
  if (rel === '/tech') rel = '/tech.html';
  if (rel === '/admin') rel = '/admin.html';
  const filePath = path.join(WEB_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!filePath.startsWith(WEB_DIR)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      securityHeaders(res);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    securityHeaders(res);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (_) {
    res.writeHead(400).end();
    return;
  }
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204).end();
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((err) => {
      if (err && err.message === 'body-too-large') return fail(res, 'invalid-input', 413);
      if (err && err.message === 'bad-json') return fail(res, 'invalid-input', 400);
      console.error('[api]', err);
      log.write('system.error', { severity: 'error', actor: 'system', detail: { message: String(err && err.message) } });
      try {
        fail(res, 'server-error', 500);
      } catch (_) {
        /* headers already sent */
      }
    });
    return;
  }
  serveStatic(req, res, url);
});

// --------------------------------------------------------------- WebSocket
attach(server, '/ws', (conn, url) => {
  conn.role = null;
  conn.on('message', (data, isBinary) => {
    if (isBinary) {
      if (conn.role === 'client' && conn.currentSession) {
        sessions.relayFrame(conn.currentSession, data);
      }
      return;
    }
    let msg;
    try {
      msg = JSON.parse(data);
    } catch (_) {
      return;
    }
    try {
      routeWs(conn, msg);
    } catch (err) {
      console.error('[ws]', err);
      conn.sendJSON({ t: 'error', code: 'server-error' });
    }
  });

  conn.on('error', (err) => {
    log.write('system.socket_error', {
      severity: 'warn',
      actor: conn.role || 'unknown',
      ip: conn.ip,
      detail: { message: String(err && err.message) },
    });
  });

  conn.on('close', () => {
    if (conn.role === 'client' && conn.currentSession) {
      sessions.endSession(conn.currentSession, 'client-disconnected', 'client');
    }
    if (conn.role === 'tech' && conn.currentSession) {
      sessions.endSession(conn.currentSession, 'tech-disconnected', 'tech');
    }
  });

  conn.sendJSON({ t: 'server:hello', version: '1.0.0', settings: publicSettings() });
});

function routeWs(conn, msg) {
  switch (msg.t) {
    // ------------------------------------------------ client (the PC being helped)
    case 'client:hello': {
      if (conn.role) return;
      conn.role = 'client';
      const session = sessions.createSession(conn, msg);
      conn.currentSession = session;
      conn.sendJSON({
        t: 'client:welcome',
        sessionId: session.id,
        code: session.codeDisplay,
        settings: publicSettings(),
        serverTime: Date.now(),
      });
      return;
    }
    case 'client:decision': {
      if (conn.role !== 'client' || !conn.currentSession) return;
      sessions.handleDecision(conn.currentSession, msg);
      return;
    }
    case 'client:clipboard': {
      if (conn.role !== 'client' || !conn.currentSession) return;
      const s = conn.currentSession;
      if (s.state !== 'live') return;
      if (!s.perms.clipboard) return;
      const text = String(msg.text == null ? '' : msg.text);
      if (Buffer.byteLength(text) > 1024 * 1024) return;
      if (s.tech && !s.tech.closed) s.tech.sendJSON({ t: 'tech:clipboard', text });
      return;
    }
    case 'client:file-start':
    case 'client:file-chunk':
    case 'client:file-end': {
      if (conn.role !== 'client' || !conn.currentSession) return;
      sessions.relayTransfer(conn.currentSession, msg);
      return;
    }
    case 'client:end': {
      if (conn.role !== 'client' || !conn.currentSession) return;
      sessions.endSession(conn.currentSession, String(msg.reason || 'client-ended'), 'client');
      return;
    }
    case 'client:event': {
      if (!conn.currentSession) return;
      log.write('client.event', {
        actor: 'client',
        session: conn.currentSession.id,
        ip: conn.ip,
        detail: { kind: String(msg.kind || '').slice(0, 60), detail: String(msg.detail || '').slice(0, 300) },
      });
      return;
    }
    case 'client:stats': {
      if (!conn.currentSession) return;
      const s = conn.currentSession;
      s.lastFrameAt = s.lastFrameAt || Date.now();
      if (s.tech && !s.tech.closed) {
        s.tech.sendJSON({
          t: 'tech:stats',
          fps: Number(msg.fps) || 0,
          kbps: Number(msg.kbps) || 0,
          frames: s.frames,
        });
      }
      return;
    }

    // ------------------------------------------------ technician (browser)
    case 'tech:hello': {
      const rec = tokens.check(String(msg.token || ''));
      if (!rec) {
        conn.sendJSON({ t: 'tech:auth', ok: false, code: 'unauthorized' });
        conn.close(1008, 'unauthorized');
        return;
      }
      const account = store.accountById(rec.accountId);
      if (!account) {
        conn.sendJSON({ t: 'tech:auth', ok: false, code: 'unauthorized' });
        conn.close(1008, 'unauthorized');
        return;
      }
      conn.role = 'tech';
      conn.account = account;
      conn.sendJSON({
        t: 'tech:auth',
        ok: true,
        account: {
          id: account.id,
          username: account.username,
          name: account.name,
          role: account.role,
          balance: account.balance,
          ratePerMinute: account.ratePerMinute,
          currency: store.settings.currency,
        },
        settings: publicSettings(),
      });
      log.write('tech.connected', { actor: account.username, account: account.id, ip: conn.ip });
      return;
    }
    case 'tech:connect': {
      if (conn.role !== 'tech') return;
      if (conn.currentSession && conn.currentSession.state !== 'ended') {
        conn.sendJSON({ t: 'tech:error', code: 'session-busy' });
        return;
      }
      const result = sessions.requestConnection(conn, conn.account, msg.code);
      if (!result.ok) {
        conn.sendJSON({ t: 'tech:error', code: result.error, ...i18n.t(result.error, store.settings.defaultLang) });
        return;
      }
      conn.currentSession = result.session;
      conn.sendJSON({ t: 'tech:waiting', sessionId: result.session.id, client: { name: result.session.clientName } });
      return;
    }
    case 'tech:input': {
      if (conn.role !== 'tech' || !conn.currentSession) return;
      sessions.relayInput(conn.currentSession, msg);
      return;
    }
    case 'tech:clipboard': {
      if (conn.role !== 'tech' || !conn.currentSession) return;
      const r = sessions.relayClipboard(conn.currentSession, msg);
      if (!r.ok) conn.sendJSON({ t: 'tech:blocked', what: 'clipboard', reason: r.error });
      return;
    }
    case 'tech:file-start':
    case 'tech:file-chunk':
    case 'tech:file-end': {
      if (conn.role !== 'tech' || !conn.currentSession) return;
      const r = sessions.relayTransfer(conn.currentSession, msg);
      if (!r.ok) conn.sendJSON({ t: 'tech:blocked', what: 'files', reason: r.error });
      return;
    }
    case 'tech:end': {
      if (conn.role !== 'tech' || !conn.currentSession) return;
      sessions.endSession(conn.currentSession, 'tech-ended', 'tech');
      return;
    }
    case 'tech:ping': {
      conn.sendJSON({ t: 'tech:pong', at: Date.now() });
      return;
    }
    default:
      return;
  }
}

// --------------------------------------------------------------------- start
function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const net of ifaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

server.listen(ARGS.port, ARGS.host, () => {
  const lines = [];
  lines.push('');
  lines.push('  RemoteSupport relay server is running');
  lines.push('  ------------------------------------');
  lines.push('  Technician console : http://localhost:' + ARGS.port + '/tech');
  lines.push('  Admin console      : http://localhost:' + ARGS.port + '/admin');
  const lan = lanAddresses();
  if (lan.length) {
    lines.push('  On the network     : ' + lan.map((a) => 'http://' + a + ':' + ARGS.port).join(', '));
  }
  if (firstRun) {
    lines.push('');
    lines.push('  FIRST RUN - accounts created:');
    lines.push('    admin / ' + firstRun.adminPass);
    lines.push('    tech1 / ' + firstRun.techPass);
    lines.push('    (also saved in ' + firstRun.file + ')');
  }
  lines.push('');
  console.log(lines.join('\n'));
});

process.on('SIGINT', () => {
  log.write('system.shutdown', { actor: 'system' });
  process.exit(0);
});
