'use strict';
/*
 * logging.js - Hash-chained JSONL event log with CSV export.
 *
 * Every event line carries the hash of the previous line, so deleting or
 * editing an old line breaks the chain and `verifyChain()` reports it. The
 * field names follow the format used by MiniSIEM so these logs can be dropped
 * straight into that pipeline.
 *
 * Line shape:
 *   { seq, ts, event, severity, actor, ip, session, account, detail, prev, hash }
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SEVERITIES = ['info', 'warn', 'error', 'critical'];

class EventLog {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.seq = 0;
    this.lastHash = 'GENESIS';
    this._bootstrap();
  }

  _fileFor(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return path.join(this.dir, `events-${y}-${m}-${d}.jsonl`);
  }

  // Continue the chain from the newest existing line so restarts do not reset it.
  _bootstrap() {
    const files = fs
      .readdirSync(this.dir)
      .filter((f) => /^events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort();
    if (!files.length) return;
    const last = files[files.length - 1];
    const lines = fs
      .readFileSync(path.join(this.dir, last), 'utf8')
      .split('\n')
      .filter(Boolean);
    if (!lines.length) return;
    try {
      const obj = JSON.parse(lines[lines.length - 1]);
      this.seq = obj.seq || 0;
      this.lastHash = obj.hash || 'GENESIS';
    } catch (_) {
      /* corrupt tail: start a fresh chain segment */
    }
  }

  static hashLine(core) {
    return crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex');
  }

  write(event, opts = {}) {
    const now = new Date();
    const severity = SEVERITIES.includes(opts.severity) ? opts.severity : 'info';
    const core = {
      seq: this.seq + 1,
      ts: now.toISOString(),
      event,
      severity,
      actor: opts.actor || 'system',
      ip: opts.ip || '',
      session: opts.session || '',
      account: opts.account || '',
      detail: opts.detail === undefined ? {} : opts.detail,
      prev: this.lastHash,
    };
    const hash = EventLog.hashLine(core);
    const line = { ...core, hash };
    this.seq = core.seq;
    this.lastHash = hash;
    fs.appendFileSync(this._fileFor(now), JSON.stringify(line) + '\n', 'utf8');
    return line;
  }

  /** Read events, newest first, with optional filters. */
  query({ from, to, event, severity, limit = 500, offset = 0, search } = {}) {
    const files = fs
      .readdirSync(this.dir)
      .filter((f) => /^events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort();
    const fromTs = from ? Date.parse(from) : 0;
    const toTs = to ? Date.parse(to) : Infinity;
    const out = [];
    for (let i = files.length - 1; i >= 0; i -= 1) {
      const lines = fs
        .readFileSync(path.join(this.dir, files[i]), 'utf8')
        .split('\n')
        .filter(Boolean);
      for (let j = lines.length - 1; j >= 0; j -= 1) {
        let obj;
        try {
          obj = JSON.parse(lines[j]);
        } catch (_) {
          continue;
        }
        const t = Date.parse(obj.ts);
        if (t < fromTs || t > toTs) continue;
        if (event && obj.event !== event) continue;
        if (severity && obj.severity !== severity) continue;
        if (search) {
          const hay = (obj.event + ' ' + obj.actor + ' ' + JSON.stringify(obj.detail)).toLowerCase();
          if (!hay.includes(String(search).toLowerCase())) continue;
        }
        out.push(obj);
      }
    }
    return { total: out.length, items: out.slice(offset, offset + limit) };
  }

  /** Verify the hash chain across every log file. */
  verifyChain() {
    const files = fs
      .readdirSync(this.dir)
      .filter((f) => /^events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort();
    let prev = 'GENESIS';
    let checked = 0;
    for (const f of files) {
      const lines = fs.readFileSync(path.join(this.dir, f), 'utf8').split('\n').filter(Boolean);
      for (const line of lines) {
        let obj;
        try {
          obj = JSON.parse(line);
        } catch (_) {
          return { ok: false, checked, brokenAt: { file: f, reason: 'unparsable line' } };
        }
        const { hash, ...core } = obj;
        if (core.prev !== prev) {
          return { ok: false, checked, brokenAt: { file: f, seq: obj.seq, reason: 'prev hash mismatch' } };
        }
        if (EventLog.hashLine(core) !== hash) {
          return { ok: false, checked, brokenAt: { file: f, seq: obj.seq, reason: 'line hash mismatch' } };
        }
        prev = hash;
        checked += 1;
      }
    }
    return { ok: true, checked };
  }

  toCSV(items) {
    const cols = ['seq', 'ts', 'event', 'severity', 'actor', 'ip', 'session', 'account', 'detail', 'hash'];
    const esc = (v) => {
      const s = typeof v === 'string' ? v : JSON.stringify(v === undefined ? '' : v);
      return '"' + String(s).replace(/"/g, '""') + '"';
    };
    const rows = [cols.join(',')];
    for (const it of items) rows.push(cols.map((c) => esc(it[c])).join(','));
    return rows.join('\r\n');
  }
}

module.exports = { EventLog, SEVERITIES };
