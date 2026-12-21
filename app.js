'use strict';
/**
 * Shared client layer: API calls, session token, real-time connection and the
 * global state store. No domain data is kept in localStorage — only the
 * session token (a credential, not data). Everything else comes from the
 * shared backend:
 *   - Supabase (window.GARDEN_SUPABASE) -> PostgREST RPC + Realtime websocket
 *   - local Node server (window.GARDEN_API / same origin) -> REST + SSE
 */
(function () {
  const TOKEN_KEY = 'garden.session.v2';
  const SB = (window.GARDEN_SUPABASE && window.GARDEN_SUPABASE.url && window.GARDEN_SUPABASE.anonKey)
    ? { url: String(window.GARDEN_SUPABASE.url).replace(/\/$/, ''), anonKey: window.GARDEN_SUPABASE.anonKey }
    : null;
  const listeners = new Map();
  let clockOffset = 0;
  let sseCtrl = null;
  let ws = null;
  let pollTimer = 0;
  let connectedOnce = false;
  let reconnectTimer = 0;
  let refreshTimer = 0;
  let refreshing = null;
  const pendingLive = new Set();

  function resolveBase() {
    if (typeof window.GARDEN_API === 'string') return window.GARDEN_API.replace(/\/$/, '');
    const h = location.hostname;
    if (h === '127.0.0.1' || h === 'localhost') {
      return location.port === '9174' ? '' : 'http://127.0.0.1:9174';
    }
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
    box.textContent = message || 'Server bilan aloqa yo‘q. Umumiy reyting, ovoz berish va hisob funksiyalari uchun internet aloqasini tekshiring.';
  }
  const base = resolveBase();
  const apiUrl = p => {
    if (!p) return p;
    if (/^(?:data:|blob:|https?:)/i.test(p)) return p;
    return base + p;
  };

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

  function clearAuthLocal() {
    setToken('');
    if (Garden.state) {
      Garden.state.me = null;
      Garden.state.ratingMine = {};
      Garden.state.saved = [];
      Garden.state.notifications = [];
      Garden.state.unread = 0;
    }
  }

  // ---------- Supabase RPC transport ----------
  async function rpc(fn, args) {
    let res;
    try {
      res = await fetch(SB.url + '/rest/v1/rpc/' + fn, {
        method: 'POST',
        headers: {
          apikey: SB.anonKey,
          Authorization: 'Bearer ' + SB.anonKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(args || {}),
        cache: 'no-store',
        signal: AbortSignal.timeout ? AbortSignal.timeout(60000) : undefined
      });
    } catch {
      throw new Error('Server bilan aloqa yo‘q. Qayta urinib ko‘ring.');
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) {
      const err = new Error((data && (data.message || data.error)) || 'So‘rov bajarilmadi.');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function splitPath(path) {
    const i = path.indexOf('?');
    const p = i >= 0 ? path.slice(0, i) : path;
    const q = new URLSearchParams(i >= 0 ? path.slice(i + 1) : '');
    return { p, q };
  }

  // Maps the REST contract (/api/...) onto Supabase RPC functions.
  async function sbApi(method, path, body) {
    const token = getToken();
    const b = body || {};
    const { p, q } = splitPath(path);
    let fn = '';
    let args = {};
    const seg = p.split('/');
    const has = v => (v === undefined ? null : v);

    if (method === 'GET' && p === '/api/state') {
      fn = 'garden_state'; args = { p_token: token || null };
    } else if (method === 'POST' && p === '/api/register') {
      fn = 'garden_register'; args = { p_username: b.username, p_pass: b.pass, p_ref: b.ref || '' };
    } else if (method === 'POST' && p === '/api/login') {
      fn = 'garden_login'; args = { p_username: b.username, p_pass: b.pass };
    } else if (method === 'POST' && p === '/api/logout') {
      fn = 'garden_logout'; args = { p_token: token || null };
    } else if (method === 'POST' && p === '/api/import-local') {
      fn = 'garden_import_local'; args = { p_token: token, p_ratings: b.ratings || {}, p_saved: b.saved || [] };
    } else if (method === 'POST' && p === '/api/rate') {
      fn = 'garden_rate'; args = { p_token: token, p_scene: b.scene, p_stars: b.stars };
    } else if (method === 'POST' && p === '/api/saved/toggle') {
      fn = 'garden_toggle_saved'; args = { p_token: token, p_scene: b.scene };
    } else if (method === 'GET' && p === '/api/comments') {
      fn = 'garden_comments'; args = {
        p_token: token || null,
        p_scene: q.get('scene') || 'global',
        p_before: q.get('before') ? Number(q.get('before')) : null
      };
    } else if (method === 'POST' && p === '/api/comments') {
      fn = 'garden_post_comment'; args = { p_token: token, p_scene: b.scene, p_body: b.body };
    } else if (method === 'DELETE' && /^\/api\/comments\/\d+$/.test(p)) {
      fn = 'garden_delete_comment'; args = { p_token: token, p_id: Number(seg[3]) };
    } else if (method === 'POST' && p === '/api/names/propose') {
      fn = 'garden_propose_name'; args = { p_token: token, p_obj_key: b.objKey, p_name: b.name };
    } else if (method === 'POST' && p === '/api/names/vote') {
      fn = 'garden_vote_name'; args = { p_token: token, p_proposal_id: Number(b.proposalId) };
    } else if (method === 'GET' && p === '/api/names/history') {
      fn = 'garden_name_history'; args = { p_obj_key: q.get('objKey') || '' };
    } else if (method === 'GET' && p === '/api/profile') {
      fn = 'garden_profile'; args = { p_token: token };
    } else if (method === 'POST' && p === '/api/profile') {
      fn = 'garden_update_profile'; args = {
        p_token: token,
        p_display_name: has(b.display_name),
        p_bio: has(b.bio),
        p_avatar: has(b.avatar),
        p_new_pass: has(b.newPass),
        p_current_pass: has(b.currentPass)
      };
    } else if (method === 'POST' && p === '/api/notifications/read') {
      fn = 'garden_notifications_read'; args = { p_token: token, p_id: b.id ? Number(b.id) : null, p_all: !!b.all };
    } else if (method === 'POST' && p === '/api/orders') {
      fn = 'garden_create_order'; args = { p_token: token, p_title: b.title, p_note: b.note || '', p_method: b.method, p_image: b.image };
    } else if (method === 'GET' && /^\/api\/orders\/\d+\/file$/.test(p)) {
      fn = 'garden_order_file'; args = { p_token: token, p_order_id: Number(seg[3]), p_kind: q.get('kind') === 'result' ? 'result' : 'source' };
    } else if (method === 'GET' && /^\/api\/scene\/[a-zA-Z0-9_-]+$/.test(p)) {
      fn = 'garden_scene'; args = { p_id: decodeURIComponent(seg[3] || '') };
    } else if (method === 'GET' && p === '/api/admin/overview') {
      fn = 'garden_admin_overview'; args = { p_token: token };
    } else if (method === 'POST' && /^\/api\/admin\/users\/\d+\/role$/.test(p)) {
      fn = 'garden_admin_set_role'; args = { p_token: token, p_user_id: Number(seg[4]), p_role: b.role };
    } else if (method === 'POST' && p === '/api/admin/ratings/delete') {
      fn = 'garden_admin_delete_rating'; args = { p_token: token, p_user_id: Number(b.userId), p_scene: b.scene };
    } else if (method === 'POST' && /^\/api\/admin\/rounds\/\d+\/resolve$/.test(p)) {
      fn = 'garden_admin_resolve'; args = { p_token: token, p_round_id: Number(seg[4]), p_proposal_id: Number(b.proposalId) };
    } else if (method === 'POST' && p === '/api/admin/names/set') {
      fn = 'garden_admin_set_name'; args = { p_token: token, p_obj_key: b.objKey, p_name: b.name };
    } else if (method === 'POST' && /^\/api\/admin\/orders\/\d+$/.test(p)) {
      fn = 'garden_admin_update_order'; args = {
        p_token: token, p_order_id: Number(seg[4]), p_action: b.action,
        p_note: has(b.note), p_image: has(b.image)
      };
    } else if (method === 'POST' && p === '/api/admin/scenes') {
      fn = 'garden_admin_publish_scene'; args = {
        p_token: token,
        p_name: has(b.name), p_date: has(b.date), p_hue: has(b.hue),
        p_gain: has(b.gain), p_edge_soft: has(b.edgeSoft), p_seed: has(b.seed),
        p_image: has(b.image), p_thumb: has(b.thumb)
      };
    } else if (method === 'DELETE' && /^\/api\/admin\/scenes\/[a-zA-Z0-9_-]+$/.test(p)) {
      fn = 'garden_admin_delete_scene'; args = { p_token: token, p_id: decodeURIComponent(seg[4] || '') };
    } else if (method === 'POST' && p === '/api/admin/notify') {
      fn = 'garden_admin_broadcast'; args = { p_token: token, p_title: b.title, p_body: b.body || '', p_link: b.link || '' };
    } else if (method === 'GET' && p === '/api/admin/backup') {
      fn = 'garden_admin_backup'; args = { p_token: token };
    } else {
      throw new Error('Topilmadi.');
    }

    try {
      return await rpc(fn, args);
    } catch (e) {
      if (e.status === 401) clearAuthLocal();
      throw e;
    }
  }

  async function api(method, path, body) {
    if (SB) return sbApi(method, path, body);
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
    if (res.status === 401) clearAuthLocal();
    if (!res.ok || data.error) {
      const err = new Error(data.error || 'So‘rov bajarilmadi.');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Private order image download (works for both backends).
  async function fetchPrivate(url) {
    if (SB) {
      const data = await api('GET', url);
      const r = await fetch(data.dataUrl);
      return r.blob();
    }
    const r = await fetch(apiUrl(url), { headers: { Authorization: 'Bearer ' + getToken() } });
    if (!r.ok) throw new Error('Faylni yuklab bo‘lmadi.');
    return r.blob();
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
        if (SB && pendingLive.size) {
          const tables = new Set(pendingLive);
          pendingLive.clear();
          if (tables.has('image_orders')) emit('order', { reason: 'image_orders' });
          if (tables.has('notifications')) emit('notification', { reason: 'notifications' });
          if (tables.has('users')) emit('role', { reason: 'users' });
          if (tables.has('comments')) emit('comment', { any: true });
          if (tables.has('ratings')) emit('rating', { any: true });
          if (['scene_names', 'rename_rounds', 'name_proposals', 'name_votes', 'name_history'].some(t => tables.has(t))) {
            emit('name', { any: true });
          }
        }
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

  async function connectSSE() {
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
    reconnectTimer = setTimeout(connectSSE, 2500);
  }

  // Supabase Realtime: public broadcast channel "garden". A database trigger
  // sends a tiny event after every change; clients then reload state from DB.
  function connectRealtime() {
    clearTimeout(reconnectTimer);
    if (ws) { try { ws.onclose = null; ws.onmessage = null; ws.close(); } catch {} ws = null; }
    let sock;
    try {
      sock = new WebSocket(SB.url.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(SB.anonKey) + '&v=1.0.0');
    } catch {
      reconnectTimer = setTimeout(connectRealtime, 3000);
      return;
    }
    ws = sock;
    let hb = 0;
    let joined = false;
    sock.onopen = () => {
      sock.send(JSON.stringify({
        topic: 'realtime:garden',
        event: 'phx_join',
        payload: {
          config: { broadcast: { ack: false, self: false }, presence: { key: '' }, postgres_changes: [] },
          access_token: null
        },
        ref: '1'
      }));
      hb = setInterval(() => {
        if (sock.readyState === 1) {
          sock.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: 'hb' + Date.now() }));
        }
      }, 25000);
    };
    sock.onmessage = ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg) return;
      if (msg.event === 'phx_reply' && msg.ref === '1') { joined = true; return; }
      if (msg.event !== 'broadcast') return;
      const inner = msg.payload || {};
      const change = inner.payload || {};
      const table = change.table || inner.event || '';
      if (!table) return;
      pendingLive.add(table);
      scheduleRefresh(80);
    };
    sock.onclose = () => {
      clearInterval(hb);
      if (ws !== sock) return;
      joined = false;
      reconnectTimer = setTimeout(connectRealtime, 2500);
    };
    sock.onerror = () => { try { sock.close(); } catch {} };
  }

  function connect() {
    if (SB) {
      connectRealtime();
      if (!pollTimer) {
        pollTimer = setInterval(() => { if (!document.hidden) scheduleRefresh(0); }, 20000);
      }
      return;
    }
    connectSSE();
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
    isSupabase: !!SB,
    apiUrl,
    api,
    fetchPrivate,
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
