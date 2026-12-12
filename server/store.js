'use strict';
/*
 * store.js - Tiny JSON document store with atomic writes.
 *
 * The whole dataset (accounts, cards, invoices, settings) is small enough to
 * keep in memory and persist as one JSON file. Writes go to a temp file and
 * are renamed into place so a crash cannot leave a half-written database.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function id(prefix) {
  return prefix + '_' + crypto.randomBytes(8).toString('hex');
}

function defaultData() {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    settings: {
      serverName: 'RemoteSupport',
      defaultLang: 'ar', // 'ar' | 'en'
      currency: 'EGP',
      ratePerMinute: 5, // charge for a live support minute
      minimumTopUpMinutes: 1,
      tickSeconds: 60, // billing tick
      sessionIdleTimeoutSec: 300, // end session when the tech stops sending input/frames
      requestTimeoutSec: 30, // how long the client has to approve a connection
      maxCodeAttempts: 5, // wrong session codes before the IP is blocked
      codeBlockMinutes: 10,
      adminIdleMinutes: 30,
      techIdleMinutes: 120,
      maxFrameWidth: 1600,
      frameFps: 8,
      allowFileTransfer: true,
      allowClipboard: true,
    },
    accounts: [], // technicians / companies with a prepaid balance
    cards: [], // imported recharge cards (hashed)
    batches: [], // imported card batches
    invoices: [],
    sessions: [], // finished session records
  };
}

class Store {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.data = this._load();
  }

  _load() {
    if (!fs.existsSync(this.file)) {
      const d = defaultData();
      fs.writeFileSync(this.file, JSON.stringify(d, null, 2), 'utf8');
      return d;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Object.assign(defaultData(), parsed, {
        settings: Object.assign(defaultData().settings, parsed.settings || {}),
      });
    } catch (err) {
      const backup = this.file + '.corrupt-' + Date.now();
      fs.copyFileSync(this.file, backup);
      const d = defaultData();
      fs.writeFileSync(this.file, JSON.stringify(d, null, 2), 'utf8');
      return d;
    }
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  get settings() {
    return this.data.settings;
  }

  // ---- accounts -------------------------------------------------------
  findAccountByUser(username) {
    const u = String(username || '').toLowerCase();
    return this.data.accounts.find((a) => a.username.toLowerCase() === u) || null;
  }

  accountById(aid) {
    return this.data.accounts.find((a) => a.id === aid) || null;
  }

  addAccount({ username, password, name, role, balance = 0, ratePerMinute }) {
    const acc = {
      id: id('acc'),
      username,
      name,
      role: role === 'admin' ? 'admin' : 'tech',
      passwordHash: password,
      balance: Math.round(balance * 100) / 100,
      ratePerMinute: ratePerMinute == null ? this.settings.ratePerMinute : ratePerMinute,
      active: true,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      failedLogins: 0,
      lockedUntil: null,
    };
    this.data.accounts.push(acc);
    this.save();
    return acc;
  }

  // ---- cards ----------------------------------------------------------
  addBatch(batch) {
    this.data.batches.push(batch);
    this.save();
    return batch;
  }

  findCardByHash(h) {
    return this.data.cards.find((c) => c.codeHash === h) || null;
  }

  // ---- invoices -------------------------------------------------------
  addInvoice(inv) {
    this.data.invoices.push(inv);
    this.save();
    return inv;
  }

  addSession(rec) {
    this.data.sessions.push(rec);
    this.save();
    return rec;
  }
}

module.exports = { Store, id };
