/* RemoteSupport - demo client: a simulated desktop that speaks the real protocol.
 *
 * It plays the role of the Windows client program: it shows a session code,
 * asks the user to approve a technician, streams its "screen" as PNG frames and
 * applies the technician's mouse, keyboard, clipboard and file messages.
 * The Windows client (client-win/) does the same with the real screen and real
 * input devices.
 */
(function () {
  const t = (k) => window.RS.t(k);
  const $ = (id) => document.getElementById(id);
  const canvas = $('desktop');
  const ctx = canvas.getContext('2d');

  const state = {
    ws: null,
    code: null,
    sessionId: null,
    live: false,
    perms: { view: true, control: true, clipboard: true, files: true },
    granted: { view: true, control: false, clipboard: false, files: false },
    requestId: null,
    countdownTimer: null,
    captureTimer: null,
    statsTimer: null,
    fps: 8,
    seq: 0,
    framesSent: 0,
    bytesSent: 0,
    transfer: null,
    // simulated desktop state
    desktop: {
      cursor: { x: 480, y: 270, down: false },
      clicks: 0,
      text: '',
      focused: 'notepad',
      startOpen: false,
      lastKey: '',
      clipboard: '',
      toasts: [],
    },
  };

  function logEvent(text) {
    const list = $('eventList');
    const row = document.createElement('div');
    row.textContent = new Date().toLocaleTimeString() + '  ' + text;
    list.prepend(row);
    while (list.children.length > 60) list.lastChild.remove();
  }

  // ------------------------------------------------------------ desktop paint
  const TASKBAR_H = 42;

  const DESIGN_W = 960;
  const DESIGN_H = 540;

  function drawDesktop() {
    const w = canvas.width;
    const h = canvas.height;
    const d = state.desktop;
    // the canvas is created at exactly DESIGN_W x DESIGN_H, so no scaling is needed
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // wallpaper
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#123a4f');
    grad.addColorStop(0.55, '#0d2b3c');
    grad.addColorStop(1, '#0a1e2b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // wallpaper rings
    ctx.strokeStyle = 'rgba(80,200,190,0.10)';
    ctx.lineWidth = 2;
    for (let i = 1; i <= 5; i += 1) {
      ctx.beginPath();
      ctx.arc(w * 0.72, h * 0.35, i * 46, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ---- notepad window
    const np = { x: 70, y: 70, w: 460, h: 300 };
    drawWindow(np, 'Notepad — demo.txt', d.focused === 'notepad');
    ctx.fillStyle = '#0f1a22';
    ctx.fillRect(np.x + 1, np.y + 31, np.w - 2, np.h - 32);
    ctx.fillStyle = '#d8e6f0';
    ctx.font = '16px Consolas, monospace';
    const lines = wrapText(d.text || 'type from the technician console appears here...', 46);
    lines.slice(-12).forEach((line, i) => ctx.fillText(line, np.x + 14, np.y + 56 + i * 21));
    if (d.text && Math.floor(Date.now() / 500) % 2 === 0) {
      const lastLine = lines[lines.length - 1] || '';
      const cw = ctx.measureText(lastLine).width;
      ctx.fillRect(np.x + 14 + cw + 1, np.y + 42 + (Math.min(lines.length, 12) - 1) * 21, 2, 16);
    }

    // ---- control panel window
    const cp = { x: 560, y: 110, w: 330, h: 230 };
    drawWindow(cp, 'Control panel', d.focused === 'panel');
    ctx.fillStyle = '#0f1a22';
    ctx.fillRect(cp.x + 1, cp.y + 31, cp.w - 2, cp.h - 32);

    // button
    const btn = { x: cp.x + 24, y: cp.y + 60, w: 180, h: 44 };
    const hover = d.cursor.x > btn.x && d.cursor.x < btn.x + btn.w && d.cursor.y > btn.y && d.cursor.y < btn.y + btn.h;
    ctx.fillStyle = hover ? '#1fbfae' : '#18a999';
    roundRect(btn.x, btn.y, btn.w, btn.h, 8);
    ctx.fill();
    ctx.fillStyle = '#04231f';
    ctx.font = 'bold 15px "Segoe UI", Tahoma, sans-serif';
    ctx.fillText('Click me', btn.x + 52, btn.y + 28);

    ctx.fillStyle = '#9fb6c8';
    ctx.font = '14px "Segoe UI", Tahoma, sans-serif';
    ctx.fillText('clicks: ' + d.clicks, cp.x + 24, cp.y + 134);
    ctx.fillText('last key: ' + (d.lastKey || '-'), cp.x + 24, cp.y + 160);
    ctx.fillText('clipboard: ' + (d.clipboard ? d.clipboard.slice(0, 22) : '-'), cp.x + 24, cp.y + 186);

    // ---- taskbar
    ctx.fillStyle = 'rgba(6,14,20,0.92)';
    ctx.fillRect(0, DESIGN_H - TASKBAR_H, DESIGN_W, TASKBAR_H);
    ctx.strokeStyle = 'rgba(60,90,110,0.6)';
    ctx.beginPath();
    ctx.moveTo(0, DESIGN_H - TASKBAR_H);
    ctx.lineTo(DESIGN_W, DESIGN_H - TASKBAR_H);
    ctx.stroke();

    const startBtn = { x: 12, y: DESIGN_H - TASKBAR_H + 7, w: 78, h: 28 };
    ctx.fillStyle = d.startOpen ? '#18a999' : '#1b2b3a';
    roundRect(startBtn.x, startBtn.y, startBtn.w, startBtn.h, 6);
    ctx.fill();
    ctx.fillStyle = d.startOpen ? '#04231f' : '#cfe0ec';
    ctx.font = 'bold 13px "Segoe UI", Tahoma, sans-serif';
    ctx.fillText('Start', startBtn.x + 22, startBtn.y + 19);

    ctx.fillStyle = '#8fa5b8';
    ctx.font = '12.5px "Segoe UI", Tahoma, sans-serif';
    ctx.fillText('RemoteSupport demo desktop', startBtn.x + startBtn.w + 18, startBtn.y + 19);

    const now = new Date();
    ctx.fillStyle = '#cfe0ec';
    ctx.font = '13px Consolas, monospace';
    const clock = now.toLocaleTimeString('en-GB');
    ctx.fillText(clock, DESIGN_W - 92, startBtn.y + 19);

    if (d.startOpen) {
      const m = { x: 12, y: DESIGN_H - TASKBAR_H - 116, w: 220, h: 112 };
      ctx.fillStyle = '#16232f';
      ctx.strokeStyle = '#2c3f52';
      roundRect(m.x, m.y, m.w, m.h, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#d8e6f0';
      ctx.font = '14px "Segoe UI", Tahoma, sans-serif';
      ['Notepad', 'Control panel', 'Settings', 'Sign out'].forEach((item, i) => {
        ctx.fillText(item, m.x + 18, m.y + 28 + i * 24);
      });
    }

    // shared-screen watermark so the technician sees what is shared
    if (state.live) {
      ctx.fillStyle = 'rgba(224,82,82,0.85)';
      ctx.fillRect(DESIGN_W - 268, 12, 254, 30);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 13px "Segoe UI", Tahoma, sans-serif';
      ctx.fillText('● Screen shared with technician', DESIGN_W - 252, 32);
    }

    // cursor last, on top
    drawCursor(d.cursor.x, d.cursor.y);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  function drawWindow(rect, title, focused) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = focused ? '#22323f' : '#1a2733';
    roundRect(rect.x, rect.y, rect.w, rect.h, 9);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = focused ? '#2b4055' : '#1e2c38';
    roundRect(rect.x, rect.y, rect.w, 30, 9);
    ctx.fill();
    ctx.fillStyle = focused ? '#e7eef5' : '#a9bccd';
    ctx.font = 'bold 13px "Segoe UI", Tahoma, sans-serif';
    ctx.fillText(title, rect.x + 12, rect.y + 20);
    // window buttons
    ['—', '▢', '✕'].forEach((sym, i) => {
      ctx.fillStyle = '#8fa5b8';
      ctx.fillText(sym, rect.x + rect.w - 26 - i * 22, rect.y + 20);
    });
  }

  function drawCursor(x, y) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0b141c';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 18);
    ctx.lineTo(5, 13);
    ctx.lineTo(9, 21);
    ctx.lineTo(12, 19.5);
    ctx.lineTo(8, 11.5);
    ctx.lineTo(14, 11);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    if (state.desktop.cursor.down) {
      ctx.beginPath();
      ctx.arc(2, 2, 9, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(24,169,153,0.9)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function wrapText(text, perLine) {
    const out = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (const ch of para) {
        line += ch;
        if (line.length >= perLine) {
          out.push(line);
          line = '';
        }
      }
      out.push(line);
    }
    return out;
  }

  // ------------------------------------------------------------------- WS I/O
  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + '/ws';
  }

  function send(obj) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(obj));
  }

  function connect() {
    const ws = new WebSocket(wsUrl());
    ws.binaryType = 'arraybuffer';
    state.ws = ws;
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          t: 'client:hello',
          name: 'Demo desktop (browser)',
          machine: navigator.platform || 'browser',
          os: (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '',
          version: '1.0.0',
          caps: {
            view: $('permView').checked,
            control: $('permControl').checked,
            clipboard: $('permClipboard').checked,
            files: $('permFiles').checked,
          },
        })
      );
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }
      handle(msg);
    };
    ws.onclose = () => {
      $('statePill').textContent = t('server_offline');
      $('statePill').className = 'pill err';
      state.live = false;
      stopCapture();
      setTimeout(connect, 3000);
    };
  }

  function handle(msg) {
    switch (msg.t) {
      case 'client:welcome':
        state.code = msg.code;
        state.sessionId = msg.sessionId;
        state.fps = (msg.settings && msg.settings.frameFps) || 8;
        $('codeBox').textContent = msg.code;
        $('statePill').textContent = t('waiting_approval');
        $('statePill').className = 'pill warn';
        logEvent('session created ' + msg.code);
        startCapture();
        break;
      case 'client:request':
        state.requestId = msg.requestId;
        showApproval(msg);
        break;
      case 'client:live':
        state.live = true;
        state.granted = msg.perms;
        $('approvalBackdrop').classList.remove('on');
        $('statePill').textContent = t('live');
        $('statePill').className = 'pill live';
        $('shareBanner').classList.add('on');
        $('shareBanner').textContent =
          'الجلسة شغّالة — الفني ' + msg.tech.name + ' يرى شاشتك' +
          (msg.perms.control ? ' ويتحكم فيها' : ' (بدون تحكم)') + '. أوقف الجلسة في أي وقت بالزر الأحمر.';
        logEvent('technician connected: ' + msg.tech.name + ' perms=' + JSON.stringify(msg.perms));
        break;
      case 'client:denied':
        $('approvalBackdrop').classList.remove('on');
        logEvent('request denied (' + msg.reason + ')');
        break;
      case 'client:end':
        state.live = false;
        $('shareBanner').classList.remove('on');
        $('approvalBackdrop').classList.remove('on');
        $('statePill').textContent = t('not_live');
        $('statePill').className = 'pill';
        logEvent('session ended: ' + msg.reason);
        // a new session code is issued on reconnect
        if (state.ws) state.ws.close();
        break;
      case 'client:input':
        applyInput(msg.evs || []);
        break;
      case 'client:clipboard':
        state.desktop.clipboard = msg.text;
        logEvent('clipboard received: ' + String(msg.text).length + ' chars');
        break;
      case 'client:file-start':
        state.transfer = { id: msg.transferId, name: msg.name, chunks: [], bytes: 0 };
        logEvent('file incoming: ' + msg.name + ' (' + msg.size + ' bytes)');
        break;
      case 'client:file-chunk':
        if (state.transfer && state.transfer.id === msg.transferId) {
          state.transfer.chunks.push(msg.data);
          state.transfer.bytes += Math.ceil((msg.data.length * 3) / 4);
        }
        break;
      case 'client:file-end':
        if (state.transfer) {
          const b64 = state.transfer.chunks.join('');
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const blob = new Blob([bytes]);
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = state.transfer.name;
          a.click();
          URL.revokeObjectURL(a.href);
          logEvent('file received: ' + state.transfer.name + ' (' + bytes.length + ' bytes)');
          state.transfer = null;
        }
        break;
      case 'client:billing':
        logEvent('billing: ' + msg.minutes + ' min, ' + msg.billed + ' ' + msg.currency);
        break;
      case 'client:warning':
        logEvent('warning: ' + msg.code);
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ approval
  function showApproval(msg) {
    const backdrop = $('approvalBackdrop');
    backdrop.classList.add('on');
    $('approvalText').textContent =
      'الفني "' + msg.tech.name + '" من العنوان ' + msg.tech.ip + ' يطلب الاتصال بهذا الجهاز.';
    const p = msg.requested || {};
    $('approvalPerms').textContent =
      'المطلوب: ' + [p.view && 'مشاهدة', p.control && 'تحكم', p.clipboard && 'حافظة', p.files && 'ملفات'].filter(Boolean).join(' + ');
    let left = msg.expiresIn || 30;
    clearInterval(state.countdownTimer);
    $('approvalCountdown').textContent = 'ينتهي الطلب بعد ' + left + ' ثانية';
    state.countdownTimer = setInterval(() => {
      left -= 1;
      $('approvalCountdown').textContent = 'ينتهي الطلب بعد ' + left + ' ثانية';
      if (left <= 0) clearInterval(state.countdownTimer);
    }, 1000);
    logEvent('connection request from ' + msg.tech.name + ' @ ' + msg.tech.ip);
    if (window.__rsAutoApprove) decide(true);
  }

  function decide(approve) {
    clearInterval(state.countdownTimer);
    send({
      t: 'client:decision',
      requestId: state.requestId,
      approve,
      perms: {
        view: $('permView').checked,
        control: $('permControl').checked,
        clipboard: $('permClipboard').checked,
        files: $('permFiles').checked,
      },
    });
    if (!approve) $('approvalBackdrop').classList.remove('on');
  }

  $('approveBtn').addEventListener('click', () => decide(true));
  $('denyBtn').addEventListener('click', () => decide(false));

  $('endBtn').addEventListener('click', () => {
    send({ t: 'client:end', reason: 'client-ended' });
    state.live = false;
    $('shareBanner').classList.remove('on');
    if (state.ws) state.ws.close();
  });

  $('copyCode').addEventListener('click', () => {
    navigator.clipboard && navigator.clipboard.writeText(state.code || '');
    logEvent('code copied');
  });

  // -------------------------------------------------------------------- input
  function applyInput(evs) {
    const d = state.desktop;
    for (const ev of evs) {
      if (ev.type === 'mouse') {
        if (ev.action === 'move') {
          d.cursor.x = Math.round(ev.x * DESIGN_W);
          d.cursor.y = Math.round(ev.y * DESIGN_H);
        } else if (ev.action === 'down') {
          d.cursor.down = true;
          d.cursor.x = Math.round(ev.x * DESIGN_W);
          d.cursor.y = Math.round(ev.y * DESIGN_H);
          handleClick(d.cursor.x, d.cursor.y, ev.button);
        } else if (ev.action === 'up') {
          d.cursor.down = false;
        } else if (ev.action === 'wheel') {
          logEvent('scroll ' + Math.sign(ev.delta));
        }
      } else if (ev.type === 'key') {
        if (ev.action === 'down') {
          d.lastKey = ev.key;
          handleKey(ev);
        }
      } else if (ev.type === 'text') {
        d.text += ev.text;
        d.lastKey = ev.text.slice(-1);
        logEvent('typed text: ' + ev.text.length + ' chars');
      }
    }
    if (!state.captureTimer) drawDesktop();
  }

  function handleClick(x, y) {
    // x/y arrive already in design coordinates (see applyInput)
    const d = state.desktop;
    const h = DESIGN_H;
    // start button
    if (y > h - 42 && x < 92) {
      d.startOpen = !d.startOpen;
      return;
    }
    if (d.startOpen) {
      const m = { x: 12, y: h - 42 - 116, w: 220, h: 112 };
      if (x > m.x && x < m.x + m.w && y > m.y && y < m.y + m.h) {
        d.startOpen = false;
        logEvent('start menu item clicked');
        return;
      }
    }
    // control panel button
    const btn = { x: 584, y: 170, w: 180, h: 44 };
    if (x > btn.x && x < btn.x + btn.w && y > btn.y && y < btn.y + btn.h) {
      d.clicks += 1;
      logEvent('button clicked (' + d.clicks + ')');
      return;
    }
    // window focus
    if (x > 70 && x < 530 && y > 70 && y < 370) d.focused = 'notepad';
    if (x > 560 && x < 890 && y > 110 && y < 340) d.focused = 'panel';
  }

  function handleKey(ev) {
    const d = state.desktop;
    if (ev.key === 'Backspace') {
      d.text = d.text.slice(0, -1);
      return;
    }
    if (ev.key === 'Enter') {
      d.text += '\n';
      return;
    }
    if (ev.key === 'Tab') {
      d.text += '    ';
      return;
    }
    if (ev.key && ev.key.length === 1 && !ev.ctrl && !ev.alt && !ev.meta) {
      d.text += ev.shift ? ev.key.toUpperCase() : ev.key;
    }
  }

  // ------------------------------------------------------------------ capture
  function startCapture() {
    stopCapture();
    const interval = Math.max(60, Math.round(1000 / (state.fps || 8)));
    state.captureTimer = setInterval(captureFrame, interval);
  }

  function stopCapture() {
    clearInterval(state.captureTimer);
    clearInterval(state.statsTimer);
    state.captureTimer = null;
  }

  let encoding = false;
  function captureFrame() {
    drawDesktop();
    if (!state.live || !state.granted.view) return;
    if (encoding) return;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    encoding = true;
    canvas.toBlob((blob) => {
      if (!blob) {
        encoding = false;
        return;
      }
      blob.arrayBuffer().then((buf) => {
        const header = new ArrayBuffer(8);
        const view = new DataView(header);
        view.setUint32(0, state.seq++);
        view.setUint16(4, canvas.width);
        view.setUint16(6, canvas.height);
        const frame = new Uint8Array(8 + buf.byteLength);
        frame.set(new Uint8Array(header), 0);
        frame.set(new Uint8Array(buf), 8);
        if (state.ws && state.ws.readyState === WebSocket.OPEN) state.ws.send(frame);
        state.framesSent += 1;
        state.bytesSent += frame.length;
        encoding = false;
      });
    }, 'image/png');
  }

  function startStats() {
    state.statsTimer = setInterval(() => {
      if (!state.live) return;
      const fps = Math.round(state.framesSent / 1);
      const kbps = Math.round((state.bytesSent * 8) / 1000);
      send({ t: 'client:stats', fps, kbps });
      state.framesSent = 0;
      state.bytesSent = 0;
    }, 1000);
  }

  // --------------------------------------------------------------------- boot
  window.RS.initLang('ar');
  drawDesktop();
  connect();
  startStats();
  logEvent('demo client started');

  // test hooks
  window.__rsDemo = state;
  window.__rsDemoApprove = () => decide(true);
  window.__rsDemoDeny = () => decide(false);
})();
