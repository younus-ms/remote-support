/* RemoteSupport - technician console */
(function () {
  const t = (k) => window.RS.t(k);
  const $ = (id) => document.getElementById(id);

  const state = {
    token: null,
    account: null,
    settings: { defaultLang: 'ar' },
    ws: null,
    sessionId: null,
    live: false,
    perms: { view: false, control: false, clipboard: false, files: false },
    controlOn: false,
    frameW: 0,
    frameH: 0,
    lastFrameAt: 0,
    framesInWindow: 0,
    bytesInWindow: 0,
    windowStart: Date.now(),
    startedAt: 0,
    clockTimer: null,
    decoding: false,
    pendingFrame: null,
    lastMouse: { x: 0, y: 0 },
    mouseTimer: null,
    transfer: null,
  };

  // ---------------------------------------------------------------- helpers
  function toast(text, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function api(path, opts) {
    const o = Object.assign({ headers: {} }, opts || {});
    o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers);
    if (state.token) o.headers.Authorization = 'Bearer ' + state.token;
    if (o.body && typeof o.body !== 'string') o.body = JSON.stringify(o.body);
    return fetch(path, o).then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        const err = new Error(data.message || data.error || 'error');
        err.data = data;
        throw err;
      }
      return data;
    });
  }

  function setPill(el, text, cls) {
    el.textContent = text;
    el.className = 'pill ' + (cls || '');
  }

  function showView(name) {
    $('loginView').classList.toggle('hidden', name !== 'login');
    $('consoleView').classList.toggle('hidden', name !== 'console');
    $('signOutBtn').classList.toggle('hidden', name !== 'console');
  }

  function updateBalance() {
    if (!state.account) return;
    const pill = $('balancePill');
    pill.classList.remove('hidden');
    pill.textContent =
      t('balance') + ': ' + window.RS.fmtMoney(state.account.balance, state.account.currency) +
      ' • ' + t('rate') + ': ' + window.RS.fmtMoney(state.account.ratePerMinute, state.account.currency);
  }

  // ------------------------------------------------------------------ login
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('loginError').textContent = '';
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: { username: $('loginUser').value.trim(), password: $('loginPass').value },
      });
      state.token = data.token;
      state.account = data.account;
      state.settings = data.settings || state.settings;
      sessionStorage.setItem('rs.token', data.token);
      window.RS.initLang(state.settings.defaultLang);
      showView('console');
      updateBalance();
      connectWs();
    } catch (err) {
      $('loginError').textContent = err.message;
    }
  });

  $('signOutBtn').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (_) {
      /* ignore */
    }
    sessionStorage.removeItem('rs.token');
    state.token = null;
    if (state.ws) state.ws.close();
    showView('login');
  });

  // -------------------------------------------------------------- websocket
  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + '/ws';
  }

  function connectWs() {
    const ws = new WebSocket(wsUrl());
    ws.binaryType = 'arraybuffer';
    state.ws = ws;

    ws.onopen = () => ws.send(JSON.stringify({ t: 'tech:hello', token: state.token }));

    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return handleFrame(ev.data);
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }
      handleMessage(msg);
    };

    ws.onclose = () => {
      state.live = false;
      state.sessionId = null;
      setPill($('connPill'), t('server_offline'), 'err');
      resetViewer();
      if (state.token) setTimeout(connectWs, 3000);
    };

    ws.onerror = () => {};
  }

  function send(obj) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(obj));
  }

  // ---------------------------------------------------------------- messages
  function handleMessage(msg) {
    switch (msg.t) {
      case 'server:hello':
        state.settings = msg.settings || state.settings;
        break;
      case 'tech:auth':
        if (!msg.ok) {
          sessionStorage.removeItem('rs.token');
          state.token = null;
          showView('login');
          $('loginError').textContent = t('sign_in');
          return;
        }
        state.account = msg.account;
        updateBalance();
        break;
      case 'tech:waiting':
        $('waitingBox').classList.remove('hidden');
        $('connectBox').classList.add('hidden');
        $('noSignalBox').classList.add('hidden');
        $('viewerPlaceholder').classList.remove('hidden');
        setPill($('connPill'), t('waiting_approval'), 'warn');
        break;
      case 'tech:live':
        onLive(msg);
        break;
      case 'tech:denied':
        toast(t('denied'), 'err');
        resetViewer();
        setPill($('connPill'), t('not_live'), '');
        break;
      case 'tech:error':
        toast(msg.message || t(msg.code || 'error'), 'err');
        if (msg.code === 'insufficient-balance') $('connectMsg').textContent = t('insufficient_balance');
        if (msg.code === 'bad-code') $('connectMsg').textContent = t('bad_code');
        resetViewer();
        break;
      case 'tech:blocked':
        toast(t(msg.reason) || msg.reason, 'err');
        break;
      case 'tech:billing':
        if (state.account) state.account.balance = msg.balance;
        updateBalance();
        $('infoBilled').textContent = window.RS.fmtMoney(msg.billed, msg.currency) + ' (' + msg.minutes + ' ' + t('minutes') + ')';
        break;
      case 'tech:warning':
        if (msg.code === 'low-balance') toast(t('low_balance'), 'err');
        break;
      case 'tech:stats':
        setPill($('statsPill'), msg.fps + ' ' + t('fps'));
        break;
      case 'tech:clipboard':
        $('clipBox').value = msg.text;
        $('clipBox').select();
        toast(t('clipboard') + ': ' + String(msg.text).length + ' chars');
        break;
      case 'tech:ended':
        toast(t('ended') + (msg.reason ? ' (' + msg.reason + ')' : ''));
        if (msg.invoice) toast(t('invoice_no') + ' ' + msg.invoice.number + ' — ' + window.RS.fmtMoney(msg.invoice.amount, msg.invoice.currency));
        resetViewer();
        refreshBalance();
        break;
      case 'tech:file-start':
        state.incoming = { id: msg.transferId, name: msg.name, size: msg.size, chunks: [] };
        break;
      case 'tech:file-chunk':
        if (state.incoming && state.incoming.id === msg.transferId) state.incoming.chunks.push(msg.data);
        break;
      case 'tech:file-end':
        if (state.incoming) {
          const b64 = state.incoming.chunks.join('');
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const blob = new Blob([bytes]);
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = state.incoming.name;
          a.click();
          URL.revokeObjectURL(a.href);
          state.incoming = null;
        }
        break;
      default:
        break;
    }
  }

  async function refreshBalance() {
    try {
      const data = await api('/api/me');
      state.account = data.account;
      updateBalance();
    } catch (_) {
      /* ignore */
    }
  }

  function onLive(msg) {
    state.live = true;
    state.sessionId = msg.sessionId;
    state.perms = msg.perms;
    state.startedAt = msg.startedAt || Date.now();
    state.controlOn = !!msg.perms.control;
    $('viewerPlaceholder').classList.add('hidden');
    $('waitingBox').classList.add('hidden');
    $('noSignalBox').classList.remove('hidden');
    $('screen').classList.remove('hidden');
    $('endBtn').disabled = false;
    $('controlBtn').disabled = !msg.perms.control;
    $('controlBtn').textContent = state.controlOn ? t('control_on') : t('control_off');
    $('controlBtn').classList.toggle('primary', state.controlOn);
    $('screen').classList.toggle('no-control', !state.controlOn);
    $('infoClient').textContent = msg.client.name;
    $('infoMachine').textContent = msg.client.machine + (msg.client.os ? ' • ' + msg.client.os : '');
    $('infoRate').textContent = window.RS.fmtMoney(msg.billing.ratePerMinute, msg.billing.currency);
    $('infoBilled').textContent = window.RS.fmtMoney(0, msg.billing.currency);
    renderPerms();
    setPill($('connPill'), t('live'), 'live');
    startClock();
  }

  function renderPerms() {
    const list = $('permList');
    list.innerHTML = '';
    const defs = [
      ['view', 'perm_view'],
      ['control', 'perm_control'],
      ['clipboard', 'perm_clipboard'],
      ['files', 'perm_files'],
    ];
    for (const [key, label] of defs) {
      const el = document.createElement('span');
      el.className = 'pill ' + (state.perms[key] ? 'ok' : '');
      el.textContent = (state.perms[key] ? '✓ ' : '✕ ') + t(label);
      list.appendChild(el);
    }
  }

  function startClock() {
    clearInterval(state.clockTimer);
    state.clockTimer = setInterval(() => {
      const sec = (Date.now() - state.startedAt) / 1000;
      $('clockPill').textContent = window.RS.fmtDuration(sec);
    }, 500);
  }

  function resetViewer() {
    state.live = false;
    state.sessionId = null;
    state.controlOn = false;
    state.framesInWindow = 0;
    state.bytesInWindow = 0;
    clearInterval(state.clockTimer);
    $('clockPill').textContent = '00:00';
    $('screen').classList.add('hidden');
    $('noSignalBox').classList.add('hidden');
    $('viewerPlaceholder').classList.remove('hidden');
    $('connectBox').classList.remove('hidden');
    $('waitingBox').classList.add('hidden');
    $('connectMsg').textContent = '';
    $('endBtn').disabled = true;
    $('controlBtn').disabled = true;
    $('controlBtn').textContent = t('control_off');
    $('controlBtn').classList.remove('primary');
    $('infoClient').textContent = '-';
    $('infoMachine').textContent = '-';
    $('infoBilled').textContent = '-';
    setPill($('connPill'), t('not_live'), '');
    const ctx = $('screen').getContext('2d');
    ctx && ctx.clearRect(0, 0, $('screen').width, $('screen').height);
  }

  // ----------------------------------------------------------------- frames
  function handleFrame(buffer) {
    if (buffer.byteLength < 9) return;
    const view = new DataView(buffer);
    const w = view.getUint16(4);
    const h = view.getUint16(6);
    const png = new Uint8Array(buffer, 8);
    state.framesInWindow += 1;
    state.bytesInWindow += png.length;
    state.lastFrameAt = Date.now();

    const now = Date.now();
    if (now - state.windowStart > 1000) {
      const fps = Math.round((state.framesInWindow * 1000) / (now - state.windowStart));
      const kbps = Math.round((state.bytesInWindow * 8) / (now - state.windowStart));
      setPill($('statsPill'), fps + ' ' + t('fps') + ' • ' + kbps + ' kbps');
      send({ t: 'tech:stats', fps, kbps });
      state.framesInWindow = 0;
      state.bytesInWindow = 0;
      state.windowStart = now;
    }

    if (state.decoding) {
      state.pendingFrame = { png, w, h };
      return;
    }
    drawFrame(png, w, h);
  }

  function drawFrame(png, w, h) {
    state.decoding = true;
    const blob = new Blob([png], { type: 'image/png' });
    createImageBitmap(blob)
      .then((bmp) => {
        const canvas = $('screen');
        if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
          canvas.width = bmp.width;
          canvas.height = bmp.height;
        }
        state.frameW = bmp.width;
        state.frameH = bmp.height;
        canvas.getContext('2d').drawImage(bmp, 0, 0);
        bmp.close && bmp.close();
        $('noSignalBox').classList.add('hidden');
        state.decoding = false;
        if (state.pendingFrame) {
          const p = state.pendingFrame;
          state.pendingFrame = null;
          drawFrame(p.png, p.w, p.h);
        }
      })
      .catch(() => {
        state.decoding = false;
      });
  }

  // ------------------------------------------------------------------ input
  function normalized(e) {
    const rect = $('screen').getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
  }

  const screen = $('screen');

  screen.addEventListener('mousemove', (e) => {
    if (!state.live || !state.controlOn) return;
    const p = normalized(e);
    state.lastMouse = p;
    if (state.mouseTimer) return;
    state.mouseTimer = setTimeout(() => {
      state.mouseTimer = null;
      send({ t: 'tech:input', evs: [{ type: 'mouse', action: 'move', x: state.lastMouse.x, y: state.lastMouse.y }] });
    }, 30);
  });

  screen.addEventListener('mousedown', (e) => {
    if (!state.live || !state.controlOn) return;
    screen.focus();
    const p = normalized(e);
    send({ t: 'tech:input', evs: [{ type: 'mouse', action: 'down', x: p.x, y: p.y, button: e.button }] });
    e.preventDefault();
  });

  screen.addEventListener('mouseup', (e) => {
    if (!state.live || !state.controlOn) return;
    const p = normalized(e);
    send({ t: 'tech:input', evs: [{ type: 'mouse', action: 'up', x: p.x, y: p.y, button: e.button }] });
    e.preventDefault();
  });

  screen.addEventListener('contextmenu', (e) => {
    if (state.controlOn) e.preventDefault();
  });

  screen.addEventListener('wheel', (e) => {
    if (!state.live || !state.controlOn) return;
    e.preventDefault();
    send({ t: 'tech:input', evs: [{ type: 'mouse', action: 'wheel', x: state.lastMouse.x, y: state.lastMouse.y, delta: e.deltaY }] });
  }, { passive: false });

  screen.addEventListener('keydown', (e) => {
    if (!state.live || !state.controlOn) return;
    if (e.key === 'Escape') {
      screen.blur();
      return;
    }
    e.preventDefault();
    send({
      t: 'tech:input',
      evs: [{
        type: 'key',
        action: 'down',
        key: e.key,
        code: e.code,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
        meta: e.metaKey,
        repeat: e.repeat,
      }],
    });
  });

  screen.addEventListener('keyup', (e) => {
    if (!state.live || !state.controlOn) return;
    e.preventDefault();
    send({
      t: 'tech:input',
      evs: [{
        type: 'key',
        action: 'up',
        key: e.key,
        code: e.code,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
        meta: e.metaKey,
      }],
    });
  });

  $('controlBtn').addEventListener('click', () => {
    if (!state.perms.control) return;
    state.controlOn = !state.controlOn;
    $('controlBtn').textContent = state.controlOn ? t('control_on') : t('control_off');
    $('controlBtn').classList.toggle('primary', state.controlOn);
    screen.classList.toggle('no-control', !state.controlOn);
    if (state.controlOn) screen.focus();
  });

  $('fsBtn').addEventListener('click', () => {
    const v = $('viewer');
    if (document.fullscreenElement) document.exitFullscreen();
    else v.requestFullscreen && v.requestFullscreen();
  });

  // ------------------------------------------------------------------ connect
  $('codeInput').addEventListener('input', (e) => {
    const raw = e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12);
    e.target.value = raw.replace(/(.{4})(?=.)/g, '$1-');
  });

  $('codeInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('connectBtn').click();
  });

  $('connectBtn').addEventListener('click', () => {
    const code = $('codeInput').value;
    if (!code) return;
    $('connectMsg').textContent = t('connecting');
    send({ t: 'tech:connect', code });
  });

  $('cancelWaitBtn').addEventListener('click', () => {
    send({ t: 'tech:end' });
    resetViewer();
  });

  $('endBtn').addEventListener('click', () => {
    send({ t: 'tech:end' });
    resetViewer();
  });

  // ---------------------------------------------------------------- clipboard
  $('clipSendBtn').addEventListener('click', () => {
    const text = $('clipBox').value;
    if (!text) return;
    send({ t: 'tech:clipboard', dir: 'to-client', text });
  });

  $('clipGetBtn').addEventListener('click', async () => {
    send({ t: 'tech:clipboard', dir: 'to-tech', text: '' });
  });

  $('typeSendBtn').addEventListener('click', () => {
    const text = $('typeBox').value;
    if (!text) return;
    send({ t: 'tech:input', evs: [{ type: 'text', text }] });
    $('typeBox').value = '';
  });

  // -------------------------------------------------------------------- files
  $('fileSendBtn').addEventListener('click', () => {
    const file = $('fileInput').files[0];
    if (!file) return;
    if (!state.live) return toast(t('not_live'), 'err');
    if (!state.perms.files) return toast(t('files_not_granted') || t('perm_files'), 'err');
    sendFile(file);
  });

  function sendFile(file) {
    const chunkSize = 256 * 1024;
    const transferId = 'tr' + Date.now().toString(36);
    let offset = 0;
    let seq = 0;
    const status = $('fileStatus');
    const wrap = $('fileProgressWrap');
    const bar = $('fileProgress');
    wrap.classList.remove('hidden');
    status.textContent = t('transfer_progress') + ' ' + file.name;
    send({ t: 'tech:file-start', transferId, name: file.name, size: file.size });

    const reader = new FileReader();
    const next = () => {
      if (offset >= file.size) {
        send({ t: 'tech:file-end', transferId });
        status.textContent = t('transfer_done') + ' ' + file.name;
        bar.style.width = '100%';
        setTimeout(() => wrap.classList.add('hidden'), 1500);
        return;
      }
      const slice = file.slice(offset, offset + chunkSize);
      reader.readAsDataURL(slice);
    };
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      send({ t: 'tech:file-chunk', transferId, seq: seq++, data: b64, bytes: chunkSize });
      offset += chunkSize;
      bar.style.width = Math.min(100, Math.round((offset / file.size) * 100)) + '%';
      setTimeout(next, 12);
    };
    reader.onerror = () => {
      status.textContent = t('transfer_failed');
      send({ t: 'tech:file-end', transferId });
    };
    next();
  }

  // --------------------------------------------------------------------- card
  $('redeemBtn').addEventListener('click', async () => {
    const code = $('cardInput').value.trim();
    if (!code) return;
    try {
      const data = await api('/api/cards/redeem', { method: 'POST', body: { code } });
      $('cardMsg').textContent = t('card_ok') + ': ' + window.RS.fmtMoney(data.value, data.currency);
      $('cardInput').value = '';
      refreshBalance();
    } catch (err) {
      $('cardMsg').textContent = t(err.data && err.data.error) || err.message;
    }
  });

  // ------------------------------------------------------------------- boot
  document.addEventListener('rs:lang', () => {
    setPill($('connPill'), state.live ? t('live') : t('not_live'), state.live ? 'live' : '');
    $('controlBtn').textContent = state.controlOn ? t('control_on') : t('control_off');
    renderPerms();
    updateBalance();
  });

  window.RS.initLang('ar');

  const savedToken = sessionStorage.getItem('rs.token');
  if (savedToken) {
    state.token = savedToken;
    api('/api/me')
      .then((data) => {
        state.account = data.account;
        state.settings = data.settings || state.settings;
        window.RS.initLang(state.settings.defaultLang);
        showView('console');
        updateBalance();
        connectWs();
      })
      .catch(() => {
        sessionStorage.removeItem('rs.token');
        showView('login');
      });
  } else {
    showView('login');
  }

  // expose for the automated test harness
  window.__rsTech = state;
})();
