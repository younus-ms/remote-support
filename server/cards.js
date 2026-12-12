'use strict';
/*
 * cards.js - Recharge card import and redemption.
 *
 * Cards are produced by the separate offline card generator (CardGenerator),
 * signed with the product key, and imported here as a signed batch. This
 * server never mints cards: if it is compromised, an attacker cannot create
 * balance out of nothing, only spend what was already imported.
 *
 * Card code: 25 Crockford base32 characters in five groups (125 bits).
 * Batch entry: { code, value, currency, expiresAt, sig }
 *   sig = HMAC-SHA256(productKey, `${code}|${value}|${currency}|${expiresAt}`)
 *
 * Only a SHA-256 hash of each code is stored, so a stolen database file cannot
 * be turned into usable cards.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { id } = require('./store');

const PRODUCT = 'remotesupport';

function loadOrCreateKey(keyPath) {
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  if (fs.existsSync(keyPath)) {
    return fs.readFileSync(keyPath, 'utf8').trim();
  }
  const key = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyPath, key + '\n', { mode: 0o600 });
  return key;
}

function normalizeCardCode(input) {
  return String(input || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

function cardHash(code) {
  return crypto.createHash('sha256').update(normalizeCardCode(code)).digest('hex');
}

function signCard(key, card) {
  return crypto
    .createHmac('sha256', key)
    .update(`${card.code}|${card.value}|${card.currency}|${card.expiresAt}`)
    .digest('hex')
    .slice(0, 32);
}

class CardService {
  constructor({ store, log, keyPath }) {
    this.store = store;
    this.log = log;
    this.key = loadOrCreateKey(keyPath);
  }

  /** Verify and store a signed batch. Returns a summary. */
  importBatch(raw, actor) {
    let batch;
    try {
      batch = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_) {
      return { ok: false, error: 'invalid-json' };
    }
    if (!batch || batch.product !== PRODUCT) return { ok: false, error: 'wrong-product' };
    if (!Array.isArray(batch.cards) || batch.cards.length === 0) return { ok: false, error: 'empty-batch' };
    if (batch.cards.length > 5000) return { ok: false, error: 'batch-too-large' };

    const batchId = String(batch.batchId || id('bat'));
    if (this.store.data.batches.some((b) => b.id === batchId)) {
      return { ok: false, error: 'batch-already-imported' };
    }

    const accepted = [];
    const rejected = [];
    for (const card of batch.cards) {
      const normalized = normalizeCardCode(card.code);
      if (normalized.length !== 25) {
        rejected.push({ code: card.code, reason: 'bad-length' });
        continue;
      }
      if (signCard(this.key, { ...card, code: normalized }) !== card.sig) {
        rejected.push({ code: card.code, reason: 'bad-signature' });
        continue;
      }
      const hash = cardHash(normalized);
      if (this.store.findCardByHash(hash)) {
        rejected.push({ code: card.code, reason: 'duplicate' });
        continue;
      }
      const rec = {
        id: id('crd'),
        codeHash: hash,
        value: Number(card.value) || 0,
        currency: card.currency || this.store.settings.currency,
        expiresAt: card.expiresAt || null,
        batchId,
        status: 'active',
        importedAt: new Date().toISOString(),
        redeemedAt: null,
        redeemedBy: null,
      };
      this.store.data.cards.push(rec);
      accepted.push(rec);
    }

    this.store.addBatch({
      id: batchId,
      product: PRODUCT,
      createdAt: batch.createdAt || new Date().toISOString(),
      importedAt: new Date().toISOString(),
      importedBy: actor || 'admin',
      total: batch.cards.length,
      accepted: accepted.length,
      rejected: rejected.length,
      totalValue: accepted.reduce((s, c) => s + c.value, 0),
      currency: this.store.settings.currency,
    });

    this.log.write('card.import', {
      actor: actor || 'admin',
      detail: { batchId, accepted: accepted.length, rejected: rejected.length, value: accepted.reduce((s, c) => s + c.value, 0) },
    });

    return { ok: true, batchId, accepted: accepted.length, rejected };
  }

  /** Redeem a card into an account balance. */
  redeem(rawCode, account, ip) {
    const code = normalizeCardCode(rawCode);
    if (code.length !== 25) {
      this.log.write('card.redeem_failed', {
        severity: 'warn',
        actor: 'tech:' + account.username,
        account: account.id,
        ip,
        detail: { reason: 'bad-length' },
      });
      return { ok: false, error: 'invalid-card' };
    }
    const card = this.store.findCardByHash(cardHash(code));
    if (!card) {
      this.log.write('card.redeem_failed', {
        severity: 'warn',
        actor: 'tech:' + account.username,
        account: account.id,
        ip,
        detail: { reason: 'not-found' },
      });
      return { ok: false, error: 'invalid-card' };
    }
    if (card.status === 'used') {
      this.log.write('card.redeem_failed', {
        severity: 'warn',
        actor: 'tech:' + account.username,
        account: account.id,
        ip,
        detail: { reason: 'already-used', cardId: card.id },
      });
      return { ok: false, error: 'card-used' };
    }
    if (card.expiresAt && Date.parse(card.expiresAt) < Date.now()) {
      return { ok: false, error: 'card-expired' };
    }
    card.status = 'used';
    card.redeemedAt = new Date().toISOString();
    card.redeemedBy = account.id;
    account.balance = Math.round((account.balance + card.value) * 100) / 100;
    this.store.save();
    this.log.write('card.redeemed', {
      actor: 'tech:' + account.username,
      account: account.id,
      ip,
      detail: { cardId: card.id, value: card.value, balance: account.balance },
    });
    return { ok: true, value: card.value, balance: account.balance, currency: card.currency };
  }

  stats() {
    const cards = this.store.data.cards;
    const active = cards.filter((c) => c.status === 'active');
    const used = cards.filter((c) => c.status === 'used');
    return {
      total: cards.length,
      active: active.length,
      used: used.length,
      activeValue: active.reduce((s, c) => s + c.value, 0),
      usedValue: used.reduce((s, c) => s + c.value, 0),
      batches: this.store.data.batches.length,
      currency: this.store.settings.currency,
    };
  }
}

module.exports = { CardService, PRODUCT, normalizeCardCode, cardHash, signCard };
