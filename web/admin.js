/* RemoteSupport - admin console */
(function () {
  const t = (k) => window.RS.t(k);
  const $ = (id) => document.getElementById(id);
  const state = { token: null, account: null, settings: {}, tab: 'dashboard', timer: null };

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

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function money(v) {
    return window.RS.fmtMoney(v, state.settings.currency || 'EGP');
  }

  function showView(name) {
    $('loginView').classList.toggle('hidden', name !== 'login');
    $('adminView').classList.toggle('hidden', name !== 'admin');
    $('signOutBtn').classList.toggle('hidden', name !== 'admin');
    $('whoPill').classList.toggle('hidden', name !== 'admin');
    if (name === 'admin' && state.account) {
      $('whoPill').textContent = state.account.username + ' • ' + state.account.role;
    }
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
      if (data.account.role !== 'admin') {
        $('loginError').textContent = 'admin only';
        return;
      }
      state.token = data.token;
      state.account = data.account;
      state.settings = data.settings || {};
      sessionStorage.setItem('rs.adminToken', data.token);
      window.RS.initLang(state.settings.defaultLang);
      showView('admin');
      switchTab('dashboard');
      startAutoRefresh();
    } catch (err) {
      $('loginError').textContent = err.message;
    }
  });

  $('signOutBtn').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (_) {}
    sessionStorage.removeItem('rs.adminToken');
    state.token = null;
    clearInterval(state.timer);
    showView('login');
  });

  // ------------------------------------------------------------------- tabs
  function switchTab(name) {
    state.tab = name;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== name));
    const loaders = {
      dashboard: loadDashboard,
      accounts: loadAccounts,
      cards: loadCards,
      sessions: loadSessions,
      invoices: loadInvoices,
      logs: loadLogs,
      settings: loadSettings,
    };
    (loaders[name] || (() => {}))();
  }

  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  function startAutoRefresh() {
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      if (state.tab === 'dashboard') loadDashboard();
    }, 5000);
  }

  // -------------------------------------------------------------- dashboard
  async function loadDashboard() {
    try {
      const [live, sessions, inv, cardStats] = await Promise.all([
        api('/api/sessions/live'),
        api('/api/sessions'),
        api('/api/invoices'),
        api('/api/cards/stats'),
      ]);
      const kpis = [
        [t('live_sessions'), live.sessions.length],
        [t('sessions'), sessions.total],
        [t('invoices'), money(inv.amount)],
        [t('active_cards'), cardStats.stats ? cardStats.stats.active : 0],
      ];
      $('kpis').innerHTML = kpis
        .map(([label, value]) => `<div class="kpi"><span>${esc(label)}</span><b>${esc(value)}</b></div>`)
        .join('');
      $('liveRows').innerHTML = live.sessions.length
        ? live.sessions
            .map(
              (s) => `<tr>
            <td class="mono">${esc(s.code)}</td>
            <td><span class="badge ${s.state === 'live' ? 'info' : 'warn'}">${esc(s.state)}</span></td>
            <td>${esc(s.client)}</td><td>${esc(s.tech || '-')}</td>
            <td>${esc(new Date(s.since).toLocaleTimeString())}</td></tr>`
            )
            .join('')
        : `<tr><td colspan="5" class="muted">${esc(t('no_data'))}</td></tr>`;
    } catch (err) {
      console.warn(err);
    }
  }

  // --------------------------------------------------------------- accounts
  async function loadAccounts() {
    const data = await api('/api/accounts');
    $('accRows').innerHTML = data.accounts
      .map(
        (a) => `<tr>
      <td class="mono">${esc(a.username)}</td>
      <td>${esc(a.name)}</td>
      <td><span class="badge ${a.role === 'admin' ? 'info' : ''}">${esc(a.role)}</span></td>
      <td>${esc(money(a.balance))}</td>
      <td>${esc(money(a.ratePerMinute))}</td>
      <td><button class="small" data-add="${esc(a.id)}">+100</button>
          <button class="small" data-add="${esc(a.id)}" data-amt="500">+500</button></td>
    </tr>`
      )
      .join('');
    $('accRows').querySelectorAll('[data-add]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const amount = Number(btn.dataset.amt || 100);
        await api('/api/accounts/' + btn.dataset.add + '/balance', { method: 'POST', body: { amount, note: 'admin top-up' } });
        loadAccounts();
      });
    });
  }

  $('createAccBtn').addEventListener('click', async () => {
    $('accMsg').textContent = '';
    try {
      await api('/api/accounts', {
        method: 'POST',
        body: {
          username: $('newUser').value.trim(),
          password: $('newPass').value,
          name: $('newName').value.trim(),
          role: $('newRole').value,
          balance: Number($('newBalance').value) || 0,
        },
      });
      $('accMsg').textContent = t('saved');
      loadAccounts();
    } catch (err) {
      $('accMsg').textContent = err.message;
    }
  });

  // ------------------------------------------------------------------ cards
  async function loadCards() {
    const [stats, batches] = await Promise.all([api('/api/cards/stats'), api('/api/cards/batches')]);
    const s = stats.stats || { total: 0, active: 0, used: 0, activeValue: 0, batches: 0 };
    $('cardKpis').innerHTML = [
      [t('total'), s.total],
      [t('active_cards'), s.active],
      [t('used_cards'), s.used],
      [t('value'), money(s.activeValue)],
    ]
      .map(([label, value]) => `<div class="kpi"><span>${esc(label)}</span><b>${esc(value)}</b></div>`)
      .join('');
    $('batchRows').innerHTML = batches.batches.length
      ? batches.batches
          .map(
            (b) => `<tr>
        <td class="mono">${esc(b.id)}</td><td>${esc(b.total)}</td><td>${esc(b.accepted)}</td>
        <td>${esc(b.rejected)}</td><td>${esc(money(b.totalValue))}</td>
        <td>${esc(new Date(b.importedAt).toLocaleString())}</td></tr>`
          )
          .join('')
      : `<tr><td colspan="6" class="muted">${esc(t('no_data'))}</td></tr>`;
  }

  $('importBtn').addEventListener('click', () => {
    const file = $('batchFile').files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const batch = JSON.parse(String(reader.result));
        const res = await api('/api/cards/import', { method: 'POST', body: { batch } });
        $('importMsg').textContent = t('imported') + ': ' + res.accepted + ' • ' + t('rejected') + ': ' + (res.rejected || []).length;
        loadCards();
      } catch (err) {
        $('importMsg').textContent = err.message;
      }
    };
    reader.readAsText(file);
  });

  // --------------------------------------------------------------- sessions
  async function loadSessions() {
    const data = await api('/api/sessions');
    $('sessionRows').innerHTML = data.sessions.length
      ? data.sessions
          .map(
            (s) => `<tr>
        <td class="mono">${esc(s.code)}</td><td>${esc(s.clientName)}</td><td>${esc(s.tech || '-')}</td>
        <td>${esc(window.RS.fmtDuration(s.durationSec))}</td><td>${esc(money(s.amount))}</td>
        <td>${esc(s.reason || '')}</td><td>${esc(new Date(s.endedAt).toLocaleString())}</td></tr>`
          )
          .join('')
      : `<tr><td colspan="7" class="muted">${esc(t('no_data'))}</td></tr>`;
  }

  async function loadInvoices() {
    const data = await api('/api/invoices');
    $('invoiceRows').innerHTML = data.invoices.length
      ? data.invoices
          .map(
            (i) => `<tr>
        <td class="mono">${esc(i.number)}</td><td>${esc(i.accountName)}</td>
        <td>${esc(i.minutes)}</td><td>${esc(money(i.amount))}</td>
        <td>${esc(new Date(i.createdAt).toLocaleString())}</td></tr>`
          )
          .join('')
      : `<tr><td colspan="5" class="muted">${esc(t('no_data'))}</td></tr>`;
  }

  // ------------------------------------------------------------------- logs
  async function loadLogs() {
    const q = new URLSearchParams();
    if ($('logEvent').value) q.set('event', $('logEvent').value.trim());
    if ($('logSeverity').value) q.set('severity', $('logSeverity').value);
    if ($('logSearch').value) q.set('search', $('logSearch').value.trim());
    q.set('limit', '300');
    const data = await api('/api/logs?' + q.toString());
    $('logMsg').textContent = t('total') + ': ' + data.total;
    $('logRows').innerHTML = data.items.length
      ? data.items
          .map(
            (e) => `<tr>
        <td>${esc(e.seq)}</td>
        <td class="mono">${esc(new Date(e.ts).toLocaleString())}</td>
        <td class="mono">${esc(e.event)}</td>
        <td><span class="badge ${esc(e.severity)}">${esc(e.severity)}</span></td>
        <td>${esc(e.actor)}</td>
        <td class="mono">${esc(e.ip)}</td>
        <td><pre class="log-detail">${esc(JSON.stringify(e.detail))}</pre></td></tr>`
          )
          .join('')
      : `<tr><td colspan="7" class="muted">${esc(t('no_data'))}</td></tr>`;
  }

  $('logRefresh').addEventListener('click', loadLogs);

  function exportLogs(kind) {
    const q = new URLSearchParams();
    if ($('logEvent').value) q.set('event', $('logEvent').value.trim());
    if ($('logSeverity').value) q.set('severity', $('logSeverity').value);
    if ($('logSearch').value) q.set('search', $('logSearch').value.trim());
    fetch('/api/logs/export.' + kind + '?' + q.toString(), {
      headers: { Authorization: 'Bearer ' + state.token },
    })
      .then((res) => res.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'remotesupport-logs.' + kind;
        a.click();
        URL.revokeObjectURL(a.href);
      });
  }

  $('logExportCsv').addEventListener('click', () => exportLogs('csv'));
  $('logExportJsonl').addEventListener('click', () => exportLogs('jsonl'));

  $('logVerify').addEventListener('click', async () => {
    const data = await api('/api/logs/verify');
    $('logMsg').textContent = data.chain.ok
      ? t('chain_ok') + ' (' + data.chain.checked + ')'
      : t('chain_bad') + ': ' + JSON.stringify(data.chain.brokenAt);
  });

  // --------------------------------------------------------------- settings
  async function loadSettings() {
    const data = await api('/api/settings');
    const s = data.settings;
    state.settings = s;
    $('setLang').value = s.defaultLang;
    $('setCurrency').value = s.currency;
    $('setRate').value = s.ratePerMinute;
    $('setTick').value = s.tickSeconds;
    $('setRequestTimeout').value = s.requestTimeoutSec;
    $('setIdle').value = s.sessionIdleTimeoutSec;
    $('setAttempts').value = s.maxCodeAttempts;
    $('setBlock').value = s.codeBlockMinutes;
    $('setFps').value = s.frameFps;
    $('setWidth').value = s.maxFrameWidth;
    $('setClipboard').checked = !!s.allowClipboard;
    $('setFiles').checked = !!s.allowFileTransfer;
  }

  $('saveSettings').addEventListener('click', async () => {
    try {
      const data = await api('/api/settings', {
        method: 'POST',
        body: {
          defaultLang: $('setLang').value,
          currency: $('setCurrency').value,
          ratePerMinute: Number($('setRate').value),
          tickSeconds: Number($('setTick').value),
          requestTimeoutSec: Number($('setRequestTimeout').value),
          sessionIdleTimeoutSec: Number($('setIdle').value),
          maxCodeAttempts: Number($('setAttempts').value),
          codeBlockMinutes: Number($('setBlock').value),
          frameFps: Number($('setFps').value),
          maxFrameWidth: Number($('setWidth').value),
          allowClipboard: $('setClipboard').checked,
          allowFileTransfer: $('setFiles').checked,
        },
      });
      state.settings = data.settings;
      $('settingsMsg').textContent = t('saved');
      window.RS.initLang(state.settings.defaultLang);
    } catch (err) {
      $('settingsMsg').textContent = err.message;
    }
  });

  // ------------------------------------------------------------------- boot
  window.RS.initLang('ar');
  const saved = sessionStorage.getItem('rs.adminToken');
  if (saved) {
    state.token = saved;
    api('/api/me')
      .then((data) => {
        if (data.account.role !== 'admin') throw new Error('admin only');
        state.account = data.account;
        state.settings = data.settings || {};
        window.RS.initLang(state.settings.defaultLang);
        showView('admin');
        switchTab('dashboard');
        startAutoRefresh();
      })
      .catch(() => {
        sessionStorage.removeItem('rs.adminToken');
        showView('login');
      });
  } else {
    showView('login');
  }
})();
