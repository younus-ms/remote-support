'use strict';
/*
 * tests/e2e.js - end-to-end test of the whole product in a real browser.
 *
 * Starts the relay server on a throw-away data folder, then drives two real
 * Chrome tabs: one as the client machine (the simulated desktop) and one as
 * the technician console. It checks the session code flow, approval, frame
 * streaming, mouse and keyboard control, clipboard, file transfer, billing,
 * invoices, logs and the log hash chain.
 *
 *   npm install          (installs puppeteer-core, test only)
 *   node tests/e2e.js
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const PORT = Number(process.env.RS_TEST_PORT || (4200 + Math.floor(Math.random() * 400)));
const BASE = 'http://127.0.0.1:' + PORT;
const DATA = '/tmp/rs-e2e-data';
const SHOTS = '/tmp/rs-shots';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log('  PASS  ' + name);
  } else {
    fail += 1;
    failures.push(name + (extra ? ' -> ' + JSON.stringify(extra) : ''));
    console.log('  FAIL  ' + name + (extra ? ' -> ' + JSON.stringify(extra) : ''));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(p, opts = {}) {
  const res = await fetch(BASE + p, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function main() {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.rmSync('/tmp/rs-dl', { recursive: true, force: true });
  fs.mkdirSync('/tmp/rs-dl', { recursive: true });

  const server = spawn('node', [path.join(__dirname, '..', 'server', 'server.js'), '--port', String(PORT), '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d.toString()));
  server.stderr.on('data', (d) => (serverLog += d.toString()));

  // One browser per role: this test box has a single CPU, and two heavy canvas
  // pages in one browser instance is too much for it.
  const launch = () =>
    puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
  const browserA = await launch();
  let browserB = null;
  let browserC = null;
  const browsers = [browserA];
  setTimeout(() => {
    console.log('WATCHDOG: test exceeded its time budget');
    process.exit(2);
  }, 95000).unref();

  try {
    // wait for the server
    for (let i = 0; i < 60; i += 1) {
      try {
        const h = await api('/api/health');
        if (h.body.ok) break;
      } catch (_) {
        await sleep(150);
      }
    }
    const credsFile = path.join(DATA, 'FIRST-RUN-CREDENTIALS.txt');
    const creds = fs.readFileSync(credsFile, 'utf8');
    const adminPass = creds.match(/Admin\s*: admin \/ (\S+)/)[1];
    const techPass = creds.match(/Tech\s*: tech1 \/ (\S+)/)[1];
    check('server boots and creates first-run accounts', !!adminPass && !!techPass);

    // admin: shorten the billing tick so a few seconds of session bills once
    const adminLogin = await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: adminPass } });
    check('admin login works', adminLogin.body.ok === true);
    const adminToken = adminLogin.body.token;
    const setRes = await api('/api/settings', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + adminToken },
      body: { tickSeconds: 5, ratePerMinute: 6, frameFps: 3 },
    });
    check('admin can change settings', setRes.body.ok === true && setRes.body.settings.tickSeconds === 5);

    // ---------------------------------------------------------------- client tab
    const clientPage = await browserA.newPage();
    await clientPage.setViewport({ width: 1180, height: 760 });
    const downloads = [];
    const cdp = await clientPage.target().createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp/rs-dl' });
    clientPage.on('console', (m) => {
      if (m.type() === 'error') console.log('    [client console] ' + m.text());
    });
    await clientPage.goto(BASE + '/demo-client.html', { waitUntil: 'networkidle2' });
    await clientPage.waitForFunction('window.__rsDemo && window.__rsDemo.code', { timeout: 10000 });
    const code = await clientPage.evaluate('window.__rsDemo.code');
    check('client receives a session code', /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(code), code);
    const codeShown = await clientPage.$eval('#codeBox', (el) => el.textContent.trim());
    check('session code is displayed on the client', codeShown === code);

    // ------------------------------------------------------------ technician tab
    browserB = await launch();
    browsers.push(browserB);
    const techPage = await browserB.newPage();
    await techPage.setViewport({ width: 1280, height: 800 });
    techPage.on('console', (m) => {
      if (m.type() === 'error') console.log('    [tech console] ' + m.text());
    });
    await techPage.goto(BASE + '/tech', { waitUntil: 'networkidle2' });
    await techPage.type('#loginUser', 'tech1');
    await techPage.type('#loginPass', techPass);
    await techPage.click('#loginForm button[type=submit]');
    await techPage.waitForFunction('window.__rsTech && window.__rsTech.token', { timeout: 10000 });
    check('technician can sign in', true);

    // wrong code first
    await techPage.type('#codeInput', 'AAAA-BBBB-CCCC');
    await techPage.click('#connectBtn');
    await sleep(600);
    const wrongCodeToast = await techPage.evaluate(() => document.querySelector('.toast') ? document.querySelector('.toast').textContent : '');
    check('wrong session code is rejected', /كود|code/i.test(wrongCodeToast), wrongCodeToast);
    await techPage.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));

    // right code
    await techPage.evaluate(() => (document.getElementById('codeInput').value = ''));
    await techPage.type('#codeInput', code);
    await techPage.click('#connectBtn');
    await clientPage.waitForFunction('document.getElementById("approvalBackdrop").classList.contains("on")', { timeout: 8000 });
    const approvalText = await clientPage.$eval('#approvalText', (el) => el.textContent);
    check('client is asked to approve, and sees the technician name and IP', /tech1|Technician/i.test(approvalText) && /127\.0\.0\.1|::1/.test(approvalText), approvalText);
    await clientPage.screenshot({ path: path.join(SHOTS, '02-client-approval.png') });

    await clientPage.click('#approveBtn');
    await techPage.waitForFunction('window.__rsTech.live === true', { timeout: 8000 });
    check('session goes live after the client approves', true);

    // ------------------------------------------------------------- frame flow
    await sleep(2500);
    const frameStats = await techPage.evaluate(() => {
      const c = document.getElementById('screen');
      const ctx = c.getContext('2d');
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let nonBlack = 0;
      for (let i = 0; i < data.length; i += 400) if (data[i] + data[i + 1] + data[i + 2] > 40) nonBlack += 1;
      return { w: c.width, h: c.height, nonBlack, stats: document.getElementById('statsPill').textContent };
    });
    check('technician receives real screen frames', frameStats.w === 960 && frameStats.h === 540 && frameStats.nonBlack > 200, frameStats);
    check('frame rate is reported to the technician', /\d+\s*(fps|إطار)/.test(frameStats.stats) && /kbps/.test(frameStats.stats), frameStats.stats);
    await techPage.screenshot({ path: path.join(SHOTS, '03-tech-live.png') });
    await clientPage.screenshot({ path: path.join(SHOTS, '04-client-live.png') });

    // ------------------------------------------------------------ mouse control
    const box = await techPage.$eval('#screen', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    const toPage = (nx, ny) => ({ x: box.x + nx * box.w, y: box.y + ny * box.h });

    const beforeCursor = await clientPage.evaluate('({...window.__rsDemo.desktop.cursor})');
    const p1 = toPage(0.2, 0.25);
    await techPage.mouse.move(p1.x, p1.y);
    await sleep(300);
    const afterCursor = await clientPage.evaluate('({...window.__rsDemo.desktop.cursor})');
    check('mouse movement is relayed to the client screen', Math.abs(afterCursor.x - 192) < 12 && Math.abs(afterCursor.y - 135) < 12, { beforeCursor, afterCursor });

    // click the "Click me" button (canvas coords 584..764 x 170..214)
    const btn = toPage((584 + 90) / 960, (170 + 22) / 540);
    await techPage.mouse.click(btn.x, btn.y);
    await sleep(500);
    const clicks = await clientPage.evaluate('window.__rsDemo.desktop.clicks');
    check('mouse click is relayed and handled by the client', clicks === 1, { clicks });

    // --------------------------------------------------------------- keyboard
    const noteSpot = toPage(0.35, 0.55);
    await techPage.mouse.click(noteSpot.x, noteSpot.y);
    await sleep(200);
    await techPage.keyboard.type('hello');
    await sleep(500);
    const typed = await clientPage.evaluate('window.__rsDemo.desktop.text');
    check('keyboard input is relayed to the client', typed.includes('hello'), { typed });

    // ---------------------------------------------------------------- clipboard
    await techPage.evaluate(() => {
      document.getElementById('clipBox').value = 'clipboard-from-technician';
      document.getElementById('clipSendBtn').click();
    });
    await sleep(400);
    const clip = await clientPage.evaluate('window.__rsDemo.desktop.clipboard');
    check('clipboard text reaches the client', clip === 'clipboard-from-technician', { clip });

    // ------------------------------------------------------------------- files
    const testFile = '/tmp/rs-upload-test.txt';
    fs.writeFileSync(testFile, 'file transfer payload ' + Date.now());
    const input = await techPage.$('#fileInput');
    await input.uploadFile(testFile);
    await techPage.click('#fileSendBtn');
    await sleep(2500);
    const downloaded = fs.readdirSync('/tmp/rs-dl');
    let fileOk = false;
    for (const f of downloaded) {
      if (f.includes('rs-upload-test')) {
        const content = fs.readFileSync(path.join('/tmp/rs-dl', f), 'utf8');
        fileOk = content.startsWith('file transfer payload');
      }
    }
    check('file transfer reaches the client', fileOk, downloaded);

    // ----------------------------------------------------------------- billing
    await sleep(4000);
    const techState = await techPage.evaluate('({balance: window.__rsTech.account.balance, billed: document.getElementById("infoBilled").textContent})');
    check('billing ticks and shows on the technician console', /[0-9]/.test(techState.billed), techState);

    // -------------------------------------------------------------------- end
    await techPage.click('#endBtn');
    await sleep(800);
    const inv = await api('/api/invoices', { headers: { Authorization: 'Bearer ' + adminToken } });
    check('ending the session produces an invoice', inv.body.invoices.length === 1 && inv.body.invoices[0].amount > 0, inv.body.invoices[0]);

    const sess = await api('/api/sessions', { headers: { Authorization: 'Bearer ' + adminToken } });
    check('session history records frames and duration', sess.body.sessions.length === 1 && sess.body.sessions[0].frames > 5, sess.body.sessions[0]);

    const logs = await api('/api/logs?limit=500', { headers: { Authorization: 'Bearer ' + adminToken } });
    const events = logs.body.items.map((i) => i.event);
    check(
      'log contains the session lifecycle',
      ['session.created', 'session.request', 'session.started', 'billing.tick', 'session.ended'].every((e) => events.includes(e)),
      events.slice(0, 12)
    );

    const verify = await api('/api/logs/verify', { headers: { Authorization: 'Bearer ' + adminToken } });
    check('log hash chain verifies', verify.body.chain.ok === true && verify.body.chain.checked > 5, verify.body.chain);

    const csvRes = await fetch(BASE + '/api/logs/export.csv', { headers: { Authorization: 'Bearer ' + adminToken } });
    const csv = await csvRes.text();
    check('CSV export works', csvRes.status === 200 && csv.split('\r\n').length > 5 && csv.includes('session.started'), csv.slice(0, 80));

    const jsonlRes = await fetch(BASE + '/api/logs/export.jsonl', { headers: { Authorization: 'Bearer ' + adminToken } });
    const jsonl = await jsonlRes.text();
    check('JSONL export works', jsonlRes.status === 200 && jsonl.split('\n').filter(Boolean).length > 5);

    // ------------------------------------------------------- permissions gating
    // new session with control denied
    await clientPage.reload({ waitUntil: 'networkidle2' });
    await clientPage.waitForFunction('window.__rsDemo && window.__rsDemo.code', { timeout: 10000 });
    const code2 = await clientPage.evaluate('window.__rsDemo.code');
    await clientPage.evaluate(() => {
      document.getElementById('permControl').checked = false;
      document.getElementById('permClipboard').checked = false;
    });
    await techPage.evaluate(() => (document.getElementById('codeInput').value = ''));
    await techPage.type('#codeInput', code2);
    await techPage.click('#connectBtn');
    await clientPage.waitForFunction('document.getElementById("approvalBackdrop").classList.contains("on")', { timeout: 8000 });
    await clientPage.click('#approveBtn');
    await techPage.waitForFunction('window.__rsTech.live === true', { timeout: 8000 });
    const perms = await techPage.evaluate('window.__rsTech.perms');
    check('permissions the client denied are not granted', perms.control === false && perms.clipboard === false, perms);

    await techPage.evaluate(() => {
      document.getElementById('clipBox').value = 'should-not-arrive';
      document.getElementById('clipSendBtn').click();
    });
    await sleep(400);
    const blockedClip = await clientPage.evaluate('window.__rsDemo.desktop.clipboard');
    check('clipboard is blocked when the client did not allow it', blockedClip !== 'should-not-arrive', { blockedClip });

    // ------------------------------------------------------------- admin views
    await clientPage.close();
    await techPage.close();
    browserC = await launch();
    browsers.push(browserC);
    const adminPage = await browserC.newPage();
    await adminPage.setViewport({ width: 1280, height: 860 });
    await adminPage.goto(BASE + '/admin', { waitUntil: 'networkidle2' });
    await adminPage.type('#loginUser', 'admin');
    await adminPage.type('#loginPass', adminPass);
    await adminPage.click('#loginForm button[type=submit]');
    await adminPage.waitForSelector('[data-panel="dashboard"]:not(.hidden)', { timeout: 8000 });
    await sleep(800);
    await adminPage.screenshot({ path: path.join(SHOTS, '05-admin-dashboard.png') });

    for (const [tab, shot] of [['accounts', '06-admin-accounts.png'], ['logs', '07-admin-logs.png'], ['settings', '08-admin-settings.png']]) {
      await adminPage.click(`#tabs button[data-tab="${tab}"]`);
      await sleep(700);
      await adminPage.screenshot({ path: path.join(SHOTS, shot) });
    }
    const logRows = await adminPage.$$eval('#logRows tr', (rows) => rows.length);
    check('admin log viewer renders rows', logRows > 5, { logRows });

    // ------------------------------------------------------------- card flow
    const { execFileSync } = require('child_process');
    const cardOut = '/tmp/rs-cards';
    fs.rmSync(cardOut, { recursive: true, force: true });
    const cardgenOut = execFileSync(
      'node',
      [path.join(__dirname, '..', 'tools', 'cardgen-cli.js'), '--count', '3', '--value', '50', '--key-file', path.join(DATA, 'keys', 'remotesupport.key'), '--out', cardOut],
      { encoding: 'utf8' }
    );
    const batchFile = fs.readdirSync(cardOut).find((f) => f.startsWith('batch-'));
    check('card generator produces a signed batch', !!batchFile, cardgenOut.slice(0, 120));
    const batch = JSON.parse(fs.readFileSync(path.join(cardOut, batchFile), 'utf8'));
    const imported = await api('/api/cards/import', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + adminToken },
      body: { batch },
    });
    check('signed batch imports into the server', imported.body.ok === true && imported.body.accepted === 3, imported.body);

    const techToken = (await api('/api/auth/login', { method: 'POST', body: { username: 'tech1', password: techPass } })).body.token;
    const before = (await api('/api/me', { headers: { Authorization: 'Bearer ' + techToken } })).body.account.balance;
    const redeem = await api('/api/cards/redeem', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + techToken },
      body: { code: batch.cards[0].code },
    });
    check('card redemption adds balance', redeem.body.ok === true && redeem.body.balance === Math.round((before + 50) * 100) / 100, redeem.body);
    const redeem2 = await api('/api/cards/redeem', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + techToken },
      body: { code: batch.cards[0].code },
    });
    check('the same card cannot be redeemed twice', redeem2.body.ok === false && redeem2.body.error === 'card-used', redeem2.body);

    // tampered batch must be rejected
    const bad = JSON.parse(JSON.stringify(batch));
    bad.batchId = 'tampered';
    bad.cards[0].value = 5000;
    const badImport = await api('/api/cards/import', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + adminToken },
      body: { batch: bad },
    });
    check('a tampered batch is rejected', badImport.body.ok === true && badImport.body.accepted === 0 && badImport.body.rejected.length === 3, badImport.body);

    // code lockout after repeated wrong codes
    let locked = false;
    for (let i = 0; i < 26; i += 1) {
      const r = await api('/api/auth/login', { method: 'POST', body: { username: 'nobody', password: 'x' } });
      if (r.status === 429) {
        locked = true;
        break;
      }
    }
    check('login rate limiting kicks in', locked === true);

    // i18n: server error messages carry both languages
    const errMsg = await api('/api/cards/redeem', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + techToken },
      body: { code: 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXX' },
    });
    check('server errors carry Arabic and English text', !!(errMsg.body.messages && errMsg.body.messages.ar && errMsg.body.messages.en), errMsg.body.messages);

  } catch (err) {
    fail += 1;
    failures.push('EXCEPTION: ' + err.message);
    console.log('  EXCEPTION: ' + err.stack);
    console.log('--- server log ---\n' + serverLog.slice(-3000));
  } finally {
    for (const b of browsers) {
      try {
        await b.close();
      } catch (_) {
        /* ignore */
      }
    }
    server.kill();
  }

  console.log('\n================ RESULT ================');
  console.log('passed: ' + pass + '   failed: ' + fail);
  if (failures.length) {
    console.log('failures:');
    failures.forEach((f) => console.log('  - ' + f));
  }
  console.log('screenshots: ' + SHOTS);
  process.exit(fail ? 1 : 0);
}

main();
