'use strict';
/*
 * sessions.js - Session registry and the relay between a client and a technician.
 *
 * States
 *   waiting   client connected, code shown, nobody connected
 *   requesting technician asked to connect, client must approve
 *   live      approved; frames flow client -> tech, input flows tech -> client
 *   ended     finished (any reason)
 *
 * Security rules enforced here, not in the browser:
 *   - a session code is 60 random bits, formatted XXXX-XXXX-XXXX
 *   - wrong codes are rate limited per IP and lock the IP after N tries
 *   - a technician must be authenticated and have enough balance to start
 *   - input, clipboard and files are dropped unless the client granted that
 *     permission for this session
 *   - the client can end the session at any moment, and so can the technician
 */

const crypto = require('crypto');
const { id } = require('./store');

const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O, U
const MAX_CLIPBOARD_BYTES = 1024 * 1024;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const INPUT_EVENTS_PER_SEC = 4000;
const TECH_FRAME_BUFFER_LIMIT = 4 * 1024 * 1024;

function newSessionCode() {
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i += 1) out += CODE_ALPHABET[bytes[i] % 32];
  return out;
}

function formatCode(code) {
  return code.replace(/(.{4})(.{4})(.{4})/, '$1-$2-$3');
}

/** Accepts "abcd efgh ijkl", "ABCD-EFGH-IJKL", lower case, and O/I/L typos. */
function normalizeCode(input) {
  if (typeof input !== 'string') return '';
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

class SessionManager {
  constructor({ store, log, i18n, onSessionEnd }) {
    this.store = store;
    this.log = log;
    this.i18n = i18n;
    this.onSessionEnd = onSessionEnd || (() => {});
    this.byCode = new Map(); // normalized code -> session
    this.codeAttempts = new Map(); // ip -> {count, blockedUntil}
    this.clock = setInterval(() => this._sweep(), 5000).unref();
  }

  // ---- client side -----------------------------------------------------
  createSession(conn, hello) {
    const code = newSessionCode();
    const session = {
      id: id('ses'),
      code,
      codeDisplay: formatCode(code),
      client: conn,
      tech: null,
      techAccount: null,
      state: 'waiting',
      createdAt: Date.now(),
      approvedAt: null,
      requestId: null,
      requestTimer: null,
      perms: { view: true, control: false, clipboard: false, files: false },
      caps: hello.caps || {},
      clientName: String(hello.name || 'Client').slice(0, 80),
      machine: String(hello.machine || '').slice(0, 120),
      os: String(hello.os || '').slice(0, 80),
      ip: conn.ip,
      frames: 0,
      bytes: 0,
      droppedFrames: 0,
      lastFrameAt: 0,
      lastTechInputAt: 0,
      inputCount: 0,
      minutes: 0,
      billed: 0,
      billingTimer: null,
      lastSeq: 0,
      transfer: null,
      endReason: null,
    };
    this.byCode.set(normalizeCode(code), session);
    this.log.write('session.created', {
      actor: 'client',
      ip: conn.ip,
      session: session.id,
      detail: { code: session.codeDisplay, client: session.clientName, machine: session.machine },
    });
    conn.sessionId = session.id;
    return session;
  }

  // ---- technician side -------------------------------------------------
  /**
   * A technician asks to connect with a code.
   * Returns {ok:true, session} or {ok:false, error:'...'}.
   */
  requestConnection(conn, account, rawCode) {
    const norm = normalizeCode(rawCode);
    const gate = this._checkCodeGate(conn.ip);
    if (!gate.ok) return { ok: false, error: 'too-many-attempts' };
    if (norm.length !== 12) {
      this._noteBadCode(conn.ip);
      return { ok: false, error: 'bad-code' };
    }
    const session = this.byCode.get(norm);
    if (!session || session.state === 'ended') {
      this._noteBadCode(conn.ip);
      this.log.write('session.code_rejected', {
        severity: 'warn',
        actor: 'tech:' + account.username,
        ip: conn.ip,
        account: account.id,
        detail: { code: formatCode(norm) },
      });
      return { ok: false, error: 'bad-code' };
    }
    if (session.state === 'live') return { ok: false, error: 'session-busy' };
    if (session.state === 'requesting') return { ok: false, error: 'request-pending' };
    if (session.tech && session.tech !== conn) return { ok: false, error: 'session-busy' };

    const rate = account.ratePerMinute || this.store.settings.ratePerMinute;
    if (account.balance < rate) return { ok: false, error: 'insufficient-balance' };

    session.state = 'requesting';
    session.tech = conn;
    session.techAccount = account;
    session.requestId = crypto.randomBytes(8).toString('hex');
    this.codeAttempts.delete(conn.ip);

    session.client.sendJSON({
      t: 'client:request',
      requestId: session.requestId,
      tech: { name: account.name || account.username, ip: conn.ip },
      expiresIn: this.store.settings.requestTimeoutSec,
      requested: { view: true, control: true, clipboard: true, files: this.store.settings.allowFileTransfer },
    });
    session.requestTimer = setTimeout(() => {
      if (session.state === 'requesting') {
        this.log.write('session.request_timeout', {
          severity: 'warn',
          actor: 'system',
          session: session.id,
          ip: session.ip,
          detail: { tech: account.username },
        });
        this._deny(session, 'timeout');
      }
    }, this.store.settings.requestTimeoutSec * 1000);

    this.log.write('session.request', {
      actor: 'tech:' + account.username,
      ip: conn.ip,
      account: account.id,
      session: session.id,
      detail: { client: session.clientName, code: session.codeDisplay },
    });
    return { ok: true, session, requestId: session.requestId };
  }

  /** Client answered the connection request. */
  handleDecision(session, msg) {
    if (session.state !== 'requesting') return;
    if (msg.requestId && msg.requestId !== session.requestId) return;
    clearTimeout(session.requestTimer);
    if (!msg.approve) {
      this._deny(session, 'denied');
      return;
    }
    const want = msg.perms || {};
    const caps = session.caps || {};
    session.perms = {
      view: want.view !== false && caps.view !== false,
      control: want.control === true && caps.control !== false,
      clipboard: want.clipboard === true && caps.clipboard !== false && this.store.settings.allowClipboard,
      files: want.files === true && caps.files !== false && this.store.settings.allowFileTransfer,
    };
    session.state = 'live';
    session.approvedAt = Date.now();
    session.lastTechInputAt = Date.now();

    const rate = session.techAccount.ratePerMinute || this.store.settings.ratePerMinute;
    session.client.sendJSON({
      t: 'client:live',
      sessionId: session.id,
      tech: { name: session.techAccount.name || session.techAccount.username },
      perms: session.perms,
      startedAt: session.approvedAt,
      billing: {
        ratePerMinute: rate,
        currency: this.store.settings.currency,
        balance: session.techAccount.balance,
      },
    });
    session.tech.sendJSON({
      t: 'tech:live',
      sessionId: session.id,
      client: { name: session.clientName, machine: session.machine, os: session.os },
      perms: session.perms,
      startedAt: session.approvedAt,
      billing: {
        ratePerMinute: rate,
        currency: this.store.settings.currency,
        balance: session.techAccount.balance,
      },
    });
    this._startBilling(session);
    this.log.write('session.started', {
      actor: 'tech:' + session.techAccount.username,
      ip: session.ip,
      account: session.techAccount.id,
      session: session.id,
      detail: { perms: session.perms, client: session.clientName },
    });
  }

  _deny(session, reason) {
    const techConn = session.tech;
    session.state = 'waiting';
    session.tech = null;
    const accName = session.techAccount ? session.techAccount.username : '';
    session.techAccount = null;
    session.requestId = null;
    if (techConn && !techConn.closed) {
      techConn.sendJSON({ t: 'tech:denied', reason });
      techConn.currentSession = null;
    }
    session.client.sendJSON({ t: 'client:denied', reason });
    this.log.write('session.denied', {
      severity: 'warn',
      actor: 'client',
      session: session.id,
      ip: session.ip,
      detail: { reason, tech: accName },
    });
  }

  // ---- relay -----------------------------------------------------------
  relayFrame(session, buf) {
    if (session.state !== 'live' || !session.tech || session.tech.closed) return;
    if (!session.perms.view) return;
    // Drop frames instead of buffering them: a slow viewer must not slow the client.
    if (session.tech.bufferedAmount > TECH_FRAME_BUFFER_LIMIT) {
      session.droppedFrames += 1;
      return;
    }
    if (buf.length >= 8) {
      session.lastSeq = buf.readUInt32BE(0);
    }
    session.frames += 1;
    session.bytes += buf.length;
    session.lastFrameAt = Date.now();
    session.tech.sendBinary(buf);
  }

  relayInput(session, msg) {
    if (session.state !== 'live' || !session.client || session.client.closed) return;
    if (!session.perms.control) {
      session.tech.sendJSON({ t: 'tech:blocked', what: 'input', reason: 'control-not-granted' });
      return;
    }
    const now = Date.now();
    if (now - session._inputWindowStart > 1000) {
      session._inputWindowStart = now;
      session._inputWindowCount = 0;
    }
    const evs = Array.isArray(msg.evs) ? msg.evs : [msg.ev];
    session._inputWindowCount += evs.length;
    if (session._inputWindowCount > INPUT_EVENTS_PER_SEC) return;

    session.inputCount += evs.length;
    session.lastTechInputAt = now;
    session.client.sendJSON({ t: 'client:input', evs });
  }

  relayClipboard(session, msg) {
    const text = String(msg.text == null ? '' : msg.text);
    if (Buffer.byteLength(text) > MAX_CLIPBOARD_BYTES) return { ok: false, error: 'too-large' };
    if (!session.perms.clipboard) return { ok: false, error: 'clipboard-not-granted' };
    if (msg.dir === 'to-client') {
      session.client.sendJSON({ t: 'client:clipboard', text });
    } else {
      session.tech.sendJSON({ t: 'tech:clipboard', text });
    }
    this.log.write('clipboard.shared', {
      actor: 'tech',
      session: session.id,
      ip: session.ip,
      detail: { direction: msg.dir || 'to-tech', bytes: Buffer.byteLength(text) },
    });
    return { ok: true };
  }

  relayTransfer(session, msg) {
    if (!session.perms.files) return { ok: false, error: 'files-not-granted' };
    if (msg.t === 'tech:file-start') {
      const size = Number(msg.size) || 0;
      if (size > MAX_FILE_BYTES) return { ok: false, error: 'too-large' };
      const name = String(msg.name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 180);
      session.transfer = { id: msg.transferId, name, size, bytes: 0, startedAt: Date.now() };
      session.client.sendJSON({ t: 'client:file-start', transferId: msg.transferId, name, size });
      this.log.write('file.transfer_start', {
        actor: 'tech',
        session: session.id,
        ip: session.ip,
        detail: { name, size },
      });
      return { ok: true };
    }
    if (msg.t === 'tech:file-chunk') {
      if (!session.transfer || session.transfer.id !== msg.transferId) return { ok: false, error: 'no-transfer' };
      session.transfer.bytes += Number(msg.bytes) || 0;
      if (session.transfer.bytes > MAX_FILE_BYTES) return { ok: false, error: 'too-large' };
      session.client.sendJSON({ t: 'client:file-chunk', transferId: msg.transferId, data: msg.data, seq: msg.seq });
      return { ok: true };
    }
    if (msg.t === 'tech:file-end') {
      session.client.sendJSON({ t: 'client:file-end', transferId: msg.transferId });
      const t = session.transfer || { name: '?', bytes: 0 };
      this.log.write('file.transfer_complete', {
        actor: 'tech',
        session: session.id,
        ip: session.ip,
        detail: { name: t.name, bytes: t.bytes },
      });
      session.transfer = null;
      return { ok: true };
    }
    // Client -> technician direction
    if (msg.t === 'client:file-start') {
      session.tech.sendJSON({ t: 'tech:file-start', transferId: msg.transferId, name: msg.name, size: msg.size });
      return { ok: true };
    }
    if (msg.t === 'client:file-chunk') {
      session.tech.sendJSON({ t: 'tech:file-chunk', transferId: msg.transferId, data: msg.data, seq: msg.seq });
      return { ok: true };
    }
    if (msg.t === 'client:file-end') {
      session.tech.sendJSON({ t: 'tech:file-end', transferId: msg.transferId });
      return { ok: true };
    }
    return { ok: false, error: 'unknown-transfer' };
  }

  // ---- billing ---------------------------------------------------------
  _startBilling(session) {
    const tick = Math.max(5, Number(this.store.settings.tickSeconds) || 60);
    const perMinute = session.techAccount.ratePerMinute || this.store.settings.ratePerMinute;
    session.billingTimer = setInterval(() => {
      if (session.state !== 'live') return;
      const acc = session.techAccount;
      if (!acc) return;
      const charge = Math.round(((perMinute * tick) / 60) * 100) / 100;
      if (acc.balance < charge) {
        this.log.write('billing.insufficient', {
          severity: 'warn',
          actor: 'system',
          account: acc.id,
          session: session.id,
          detail: { balance: acc.balance, charge },
        });
        this.endSession(session, 'insufficient-balance', 'system');
        return;
      }
      acc.balance = Math.round((acc.balance - charge) * 100) / 100;
      session.billed = Math.round((session.billed + charge) * 100) / 100;
      session.minutes += tick / 60;
      this.store.save();
      session.client.sendJSON({
        t: 'client:billing',
        minutes: Math.round(session.minutes * 10) / 10,
        billed: session.billed,
        currency: this.store.settings.currency,
      });
      session.tech.sendJSON({
        t: 'tech:billing',
        minutes: Math.round(session.minutes * 10) / 10,
        billed: session.billed,
        balance: acc.balance,
        currency: this.store.settings.currency,
      });
      this.log.write('billing.tick', {
        actor: 'system',
        account: acc.id,
        session: session.id,
        detail: { charge, balance: acc.balance, minutes: Math.round(session.minutes * 100) / 100 },
      });
      if (acc.balance < perMinute) {
        session.client.sendJSON({ t: 'client:warning', code: 'low-balance' });
        session.tech.sendJSON({ t: 'tech:warning', code: 'low-balance' });
      }
    }, tick * 1000);
  }

  // ---- ending ----------------------------------------------------------
  endSession(session, reason, by) {
    if (!session || session.state === 'ended') return;
    const wasLive = session.state === 'live';
    session.state = 'ended';
    session.endReason = reason;
    clearInterval(session.billingTimer);
    clearTimeout(session.requestTimer);
    this.byCode.delete(normalizeCode(session.code));

    const durationSec = session.approvedAt ? Math.round((Date.now() - session.approvedAt) / 1000) : 0;
    if (wasLive && session.techAccount) {
      const invoice = {
        id: id('inv'),
        number: 'INV-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + session.id.slice(-4),
        accountId: session.techAccount.id,
        accountName: session.techAccount.name || session.techAccount.username,
        sessionId: session.id,
        clientName: session.clientName,
        minutes: Math.round(session.minutes * 100) / 100,
        ratePerMinute: session.techAccount.ratePerMinute || this.store.settings.ratePerMinute,
        amount: session.billed,
        currency: this.store.settings.currency,
        createdAt: new Date().toISOString(),
        status: 'paid-from-balance',
      };
      this.store.addInvoice(invoice);
      this.store.addSession({
        id: session.id,
        code: session.codeDisplay,
        clientName: session.clientName,
        machine: session.machine,
        os: session.os,
        tech: session.techAccount.username,
        accountId: session.techAccount.id,
        startedAt: new Date(session.approvedAt).toISOString(),
        endedAt: new Date().toISOString(),
        durationSec,
        frames: session.frames,
        bytes: session.bytes,
        inputEvents: session.inputCount,
        minutes: invoice.minutes,
        amount: invoice.amount,
        currency: invoice.currency,
        reason,
      });
      session.tech.sendJSON({ t: 'tech:ended', reason, invoice });
    } else {
      this.store.addSession({
        id: session.id,
        code: session.codeDisplay,
        clientName: session.clientName,
        machine: session.machine,
        os: session.os,
        tech: null,
        startedAt: null,
        endedAt: new Date().toISOString(),
        durationSec,
        frames: session.frames,
        bytes: session.bytes,
        inputEvents: 0,
        minutes: 0,
        amount: 0,
        currency: this.store.settings.currency,
        reason,
      });
    }

    if (session.client && !session.client.closed) session.client.sendJSON({ t: 'client:end', reason, by });
    if (session.tech && !session.tech.closed) {
      if (!wasLive) session.tech.sendJSON({ t: 'tech:ended', reason });
      session.tech.currentSession = null;
    }
    this.log.write('session.ended', {
      actor: by || 'system',
      session: session.id,
      ip: session.ip,
      account: session.techAccount ? session.techAccount.id : '',
      detail: {
        reason,
        durationSec,
        frames: session.frames,
        bytes: session.bytes,
        minutes: Math.round(session.minutes * 100) / 100,
        amount: session.billed,
      },
    });
    this.onSessionEnd(session);
  }

  // ---- housekeeping ----------------------------------------------------
  _sweep() {
    const now = Date.now();
    const idleMs = (Number(this.store.settings.sessionIdleTimeoutSec) || 300) * 1000;
    for (const session of this.byCode.values()) {
      if (session.state !== 'live') continue;
      const last = Math.max(session.lastTechInputAt, session.lastFrameAt, session.approvedAt || 0);
      if (now - last > idleMs) {
        this.endSession(session, 'idle-timeout', 'system');
      }
    }
    for (const [ip, rec] of this.codeAttempts) {
      if (rec.blockedUntil && rec.blockedUntil < now) this.codeAttempts.delete(ip);
    }
  }

  _checkCodeGate(ip) {
    const rec = this.codeAttempts.get(ip);
    if (rec && rec.blockedUntil && rec.blockedUntil > Date.now()) {
      return { ok: false };
    }
    return { ok: true };
  }

  _noteBadCode(ip) {
    const max = Number(this.store.settings.maxCodeAttempts) || 5;
    const blockMs = (Number(this.store.settings.codeBlockMinutes) || 10) * 60_000;
    const rec = this.codeAttempts.get(ip) || { count: 0, blockedUntil: 0 };
    rec.count += 1;
    if (rec.count >= max) {
      rec.blockedUntil = Date.now() + blockMs;
      rec.count = 0;
      this.log.write('security.code_lockout', {
        severity: 'error',
        actor: 'system',
        ip,
        detail: { minutes: blockMs / 60000 },
      });
    }
    this.codeAttempts.set(ip, rec);
  }

  liveSessions() {
    return [...this.byCode.values()]
      .filter((s) => s.state === 'live' || s.state === 'waiting' || s.state === 'requesting')
      .map((s) => ({
        id: s.id,
        code: s.codeDisplay,
        state: s.state,
        client: s.clientName,
        machine: s.machine,
        tech: s.techAccount ? s.techAccount.username : null,
        since: s.createdAt,
        approvedAt: s.approvedAt,
        minutes: Math.round(s.minutes * 100) / 100,
        frames: s.frames,
        bytes: s.bytes,
      }));
  }
}

module.exports = { SessionManager, normalizeCode, formatCode, newSessionCode, CODE_ALPHABET };
