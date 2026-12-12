#!/usr/bin/env node
'use strict';
/*
 * tools/cardgen-cli.js - card batch generator for RemoteSupport (companion tool).
 *
 * RemoteSupport itself never mints cards. This command line tool is the
 * offline generator side of the card architecture: it prints signed batches
 * (JSON) and a printable card sheet (HTML) using the product signing key.
 * The full CardGenerator program does the same job with a GUI.
 *
 *   node tools/cardgen-cli.js --count 20 --value 100 --out ./cards
 *   node tools/cardgen-cli.js --count 5 --value 50 --key-file data/keys/remotesupport.key
 *
 * The signing key must be the same key the relay server uses
 * (data/keys/remotesupport.key), otherwise the import will reject every card.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32

function parseArgs(argv) {
  const out = { count: 10, value: 100, currency: 'EGP', out: path.join(process.cwd(), 'cards'), keyFile: null, key: null, days: 365 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--count') out.count = Number(argv[++i]);
    else if (a === '--value') out.value = Number(argv[++i]);
    else if (a === '--currency') out.currency = argv[++i];
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--key-file') out.keyFile = path.resolve(argv[++i]);
    else if (a === '--key') out.key = argv[++i];
    else if (a === '--days') out.days = Number(argv[++i]);
  }
  return out;
}

function newCardCode() {
  // 25 characters, five groups of five: 125 bits of randomness.
  let code = '';
  while (code.length < 25) {
    for (const byte of crypto.randomBytes(32)) {
      if (code.length >= 25) break;
      code += ALPHABET[byte % 32];
    }
  }
  return code.replace(/(.{5})(?=.)/g, '$1-');
}

function normalizeCode(code) {
  return String(code || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

function signCard(key, card) {
  return crypto
    .createHmac('sha256', key)
    .update(`${normalizeCode(card.code)}|${card.value}|${card.currency}|${card.expiresAt}`)
    .digest('hex')
    .slice(0, 32);
}

function cardSheetHTML(cards, meta) {
  const rows = cards
    .map(
      (c) => `
    <div class="card">
      <div class="frame">
        <div class="brand">RemoteSupport</div>
        <div class="label">كارت شحن رصيد / Recharge card</div>
        <div class="value">${c.value} ${c.currency}</div>
        <div class="code">${c.code}</div>
        <div class="foot">صلاحية حتى ${new Date(c.expiresAt).toLocaleDateString('en-GB')}</div>
      </div>
    </div>`
    )
    .join('');
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>RemoteSupport cards ${meta.batchId}</title>
<style>
  body { font-family: "Segoe UI", Tahoma, sans-serif; background:#eef2f5; margin:0; padding:18px; }
  h1 { font-size:18px; color:#123; }
  .grid { display:grid; grid-template-columns: repeat(3, 1fr); gap:12px; }
  .card { background: linear-gradient(135deg,#0f7d5c,#18a999 55%,#0b5f52); border:3px solid #d9b64a; border-radius:12px; padding:6px; color:#fff; page-break-inside:avoid; }
  .frame { border:1px dashed rgba(255,255,255,.45); border-radius:9px; padding:10px 12px; }
  .brand { font-weight:700; font-size:15px; letter-spacing:.5px; }
  .label { font-size:11px; opacity:.9; margin-top:2px; }
  .value { display:inline-block; margin-top:8px; background:#ffe066; color:#3a2c00; font-weight:700; padding:3px 10px; border-radius:20px; font-size:14px; }
  .code { font-family: Consolas, monospace; font-size:15px; letter-spacing:1.5px; margin-top:10px; direction:ltr; text-align:center; background:rgba(0,0,0,.22); padding:7px 4px; border-radius:6px; }
  .foot { font-size:10.5px; opacity:.85; margin-top:8px; text-align:center; }
  @media print { body { background:#fff; } }
</style></head><body>
<h1>RemoteSupport — دفعة كروت ${meta.batchId} (${cards.length} كارت، قيمة ${meta.value} ${meta.currency})</h1>
<div class="grid">${rows}</div>
</body></html>`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let key = args.key;
  if (!key && args.keyFile) {
    if (!fs.existsSync(args.keyFile)) {
      console.error('Key file not found: ' + args.keyFile);
      process.exit(1);
    }
    key = fs.readFileSync(args.keyFile, 'utf8').trim();
  }
  if (!key) {
    console.error('Provide --key-file (data/keys/remotesupport.key) or --key <hex>.');
    process.exit(1);
  }
  if (!Number.isFinite(args.count) || args.count < 1 || args.count > 5000) {
    console.error('--count must be between 1 and 5000');
    process.exit(1);
  }

  const batchId = 'bat-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomBytes(3).toString('hex');
  const expiresAt = new Date(Date.now() + args.days * 86400000).toISOString();
  const cards = [];
  const seen = new Set();
  while (cards.length < args.count) {
    const code = newCardCode();
    if (seen.has(code)) continue;
    seen.add(code);
    const card = { code, value: args.value, currency: args.currency, expiresAt };
    card.sig = signCard(key, card);
    cards.push(card);
  }

  const batch = {
    product: 'remotesupport',
    batchId,
    createdAt: new Date().toISOString(),
    value: args.value,
    currency: args.currency,
    cards,
  };

  fs.mkdirSync(args.out, { recursive: true });
  const batchPath = path.join(args.out, 'batch-' + batchId + '.json');
  fs.writeFileSync(batchPath, JSON.stringify(batch, null, 2));
  const sheetPath = path.join(args.out, 'cards-' + batchId + '.html');
  fs.writeFileSync(sheetPath, cardSheetHTML(cards, { batchId, value: args.value, currency: args.currency }));

  console.log('batch file : ' + batchPath);
  console.log('card sheet : ' + sheetPath);
  console.log('cards      : ' + cards.length + ' x ' + args.value + ' ' + args.currency);
  console.log('import it from the admin console -> Cards -> Import card batch');
}

main();
