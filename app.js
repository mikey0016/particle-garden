'use strict';
/**
 * Shared client layer: API calls, session token, real-time SSE connection and
 * the global state store. No domain data is kept in localStorage — only the
 * session token (a credential, not data). Everything else comes from the server.
 */
(function () {
  const TOKEN_KEY = 'garden.session.v2';
  const listeners = new Map();
  let clockOffset = 0;
  let sseCtrl = null;
  let connectedOnce = false;
  let reconnectTimer = 0;
  let refreshTimer = 0;
  let refreshing = null;

  function resolveBase() {
    if (typeof window.GARDEN_API === 'string') return window.GARDEN_API.replace(/\/$/, '');
    const h = location.hostname;
    if (h === '127.0.0.1' || h === 'localhost') {
      return location.port === '9174' ? '' : 'http://127.0.0.1:9174';
    }
    if (h === 'zarralar.vilipay.uz') return '';
    if (h.endsWith('.github.io')) return 'https://zarralar.vilipay.uz';
    return '';
  }
  function setBackendWarning(show, message) {
    let box = document.getElementById('backendWarn');
    if (!show) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement('div');
      box.id = 'backendWarn';
      box.setAttribute('role', 'status');
      box.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:300;max-width:94vw;padding:11px 16px;border-radius:14px;background:#3b1a22;border:1px solid #7c3447;color:#ffd7df;font:13px system-ui;text-align:center;box-shadow:0 10px 28px #000a';
      document.body.append(box);
    }
    box.textContent = message || 'Server bilan aloqa yo‘q. Umumiy reyting, ovoz berish va hisob funksiyalari uchun backend server ishlashi kerak.';
  }
  const base = resolveBase();
  const apiUrl = p => base + p;

  function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } }
  function setToken(t) { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch {} }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(msg) {
    let t = document.getElementById('toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._tm);
    toast._tm = setTimeout(() => t.remove(), 3200);
  }

  async function api(method, path, body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const token = getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    let res;
    try {
      res = await fetch(apiUrl(path), {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined
      });
    } catch {
      throw new Error('Server bilan aloqa yo‘q. Qayta urinib ko‘ring.');
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      setToken('');
      if (Garden.state) {
        Garden.state.me = null;
        Garden.state.ratingMine = {};
        Garden.state.saved = [];
        Garden.state.notifications = [];
        Garden.state.unread = 0;
      }
    }
    if (!res.ok || data.error) {
      const err = new Error(data.error || 'So‘rov bajarilmadi.');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function on(name, fn) {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
    return () => listeners.get(name).delete(fn);
  }
  function emit(name, data) {
    const set = listeners.get(name);
    if (set) for (const fn of [...set]) { try { fn(data); } catch (e) { console.error(e); } }
  }

  async function refreshState() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const st = await api('GET', '/api/state');
        Garden.state = st;
        clockOffset = st.now - Date.now();
        setBackendWarning(false);
        emit('state', st);
        return st;
      } catch (e) {
        setBackendWarning(true);
        emit('offline', e);
        return Garden.state;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }
  function scheduleRefresh(delay = 80) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refreshState(), delay);
  }

  function dispatch(name, data) {
    if (name === 'hello') {
      if (connectedOnce) scheduleRefresh(0);
      connectedOnce = true;
      emit('hello', data);
      return;
    }
    if (name === 'rating') {
      const st = Garden.state;
      if (st) {
        if (!Array.isArray(st.ratings)) st.ratings = [];
        const i = st.ratings.findIndex(r => r.scene === data.scene);
        if (i >= 0) st.ratings[i] = { scene: data.scene, count: data.count, avg: data.avg };
        else st.ratings.push({ scene: data.scene, count: data.count, avg: data.avg });
      }
      emit('rating', data);
      return;
    }
    if (name === 'unread') {
      const st = Garden.state;
      if (st) { st.unread = data.unread; if (st.me) st.me.unread = data.unread; }
      emit('unread', data);
      return;
    }
    if (name === 'notification') {
      const st = Garden.state;
      if (st) {
        if (!Array.isArray(st.notifications)) st.notifications = [];
        if (data.notification && !st.notifications.some(n => n.id === data.notification.id)) {
          st.notifications.unshift(data.notification);
          if (st.notifications.length > 60) st.notifications.length = 60;
        }
        st.unread = data.unread;
        if (st.me) st.me.unread = data.unread;
      }
      emit('notification', data);
      return;
    }
    emit(name, data);
    if (name === 'name' || name === 'state' || name === 'order' || name === 'role' || name === 'admin') {
      scheduleRefresh(50);
    }
  }

  async function connect() {
    clearTimeout(reconnectTimer);
    if (sseCtrl) { try { sseCtrl.abort(); } catch {} }
    sseCtrl = new AbortController();
    const ctrl = sseCtrl;
    const token = getToken();
    try {
      const res = await fetch(apiUrl('/api/events') + (token ? '?token=' + encodeURIComponent(token) : ''), {
        headers: { Accept: 'text/event-stream' },
        signal: ctrl.signal,
        cache: 'no-store'
      });
      if (!res.ok || !res.body) throw new Error('SSE ' + res.status);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let name = 'message', raw = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) name = line.slice(6).trim();
            else if (line.startsWith('data:')) raw += line.slice(5).trim();
          }
          if (!raw) continue;
          let data = null;
          try { data = JSON.parse(raw); } catch { continue; }
          dispatch(name, data);
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    if (ctrl.signal.aborted) return;
    reconnectTimer = setTimeout(connect, 2500);
  }

  function reconnect() { connectedOnce = false; connect(); }

  function setSession(token, state) {
    setToken(token || '');
    if (state) {
      Garden.state = state;
      clockOffset = state.now - Date.now();
    }
    reconnect();
  }
  function clearSession() {
    setToken('');
    if (Garden.state) {
      Garden.state.me = null;
      Garden.state.ratingMine = {};
      Garden.state.saved = [];
      Garden.state.notifications = [];
      Garden.state.unread = 0;
    }
    reconnect();
  }

  const Garden = {
    base,
    apiUrl,
    api,
    get state() { return Garden._state || null; },
    set state(v) { Garden._state = v; },
    get token() { return getToken(); },
    get user() { return Garden._state ? Garden._state.me : null; },
    get isLoggedIn() { return !!Garden.user; },
    isAdmin() { return !!(Garden.user && Garden.user.role === 'admin'); },
    refreshState,
    scheduleRefresh,
    connect,
    reconnect,
    setSession,
    clearSession,
    on,
    emit,
    toast,
    esc,
    serverNow: () => Date.now() + clockOffset,
    ratingInfo(scene) {
      const st = Garden._state;
      const r = st && Array.isArray(st.ratings) ? st.ratings.find(x => x.scene === scene) : null;
      const mine = st && st.ratingMine ? Number(st.ratingMine[scene] || 0) : 0;
      return { avg: r ? Number(r.avg) : 0, count: r ? Number(r.count) : 0, mine };
    },
    sceneName(sceneKey, fallback) {
      const st = Garden._state;
      const m = /^(?:particles|classic|ascii|3d)\/(\d+)$/.exec(sceneKey || '');
      if (m && st && st.names && st.names['builtin:' + m[1]]) return st.names['builtin:' + m[1]];
      const c = /^custom\/([a-z0-9]+)$/.exec(sceneKey || '');
      if (c && st && st.names && st.names['custom:' + c[1]]) return st.names['custom:' + c[1]];
      return fallback || '';
    },
    isSaved(scene) {
      const st = Garden._state;
      return !!(st && Array.isArray(st.saved) && st.saved.includes(scene));
    },
    init() {
      refreshState();
      connect();
    }
  };

  window.Garden = Garden;
})();
