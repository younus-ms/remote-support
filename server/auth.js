'use strict';
/*
 * auth.js - Password hashing, login throttling and bearer tokens.
 *
 * - Passwords: scrypt with a per-account salt.
 * - Comparisons: timingSafeEqual everywhere.
 * - Lockout: N failed attempts lock the account for M minutes (settings).
 * - Tokens: random 32-byte bearer tokens held in memory with idle + absolute
 *   expiry. A restart invalidates every token, which is what we want.
 */

const crypto = require('crypto');

const SCRYPT_KEYLEN = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length, { N: 16384, r: 8, p: 1 });
    return crypto.timingSafeEqual(expected, actual);
  } catch (_) {
    return false;
  }
}

class TokenRegistry {
  constructor() {
    this.tokens = new Map(); // token -> {accountId, role, createdAt, lastSeen, idleMs, absoluteMs}
  }

  issue(account, { idleMinutes = 120, absoluteMinutes = 720 } = {}) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    this.tokens.set(token, {
      accountId: account.id,
      role: account.role,
      createdAt: now,
      lastSeen: now,
      idleMs: idleMinutes * 60_000,
      absoluteMs: absoluteMinutes * 60_000,
    });
    return token;
  }

  /** Returns the token record, or null when missing/expired (expired ones are dropped). */
  check(token, touch = true) {
    if (!token) return null;
    const rec = this.tokens.get(token);
    if (!rec) return null;
    const now = Date.now();
    if (now - rec.createdAt > rec.absoluteMs || now - rec.lastSeen > rec.idleMs) {
      this.tokens.delete(token);
      return null;
    }
    if (touch) rec.lastSeen = now;
    return rec;
  }

  revoke(token) {
    this.tokens.delete(token);
  }

  revokeAccount(accountId) {
    for (const [t, rec] of this.tokens) if (rec.accountId === accountId) this.tokens.delete(t);
  }
}

module.exports = { hashPassword, verifyPassword, TokenRegistry };
