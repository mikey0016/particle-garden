'use strict';
(() => {
  const G = window.Garden;
  const el = id => document.getElementById(id);
  const view = el('view');
  const frame = document.querySelector('#view iframe');
  const current = () => (window.currentSceneKey ? window.currentSceneKey() : 'particles/9');
  const currentObj = () => (window.currentObjKey ? window.currentObjKey() : '');
  let signup = false;
  let pendingRef = new URLSearchParams(location.search).get('ref') || '';
  try { if (pendingRef) sessionStorage.setItem('garden.ref', pendingRef); else pendingRef = sessionStorage.getItem('garden.ref') || ''; } catch {}

  // ---------- rating helpers ----------
  window.getRatingInfo = scene => G.ratingInfo(scene);
  window.isLoggedIn = () => !!G.user;
  window.isSceneSaved = scene => G.isSaved(scene);

  async function submitRating(scene, stars) {
    if (!G.user) { G.toast('Baholash uchun avval hisobingizga kiring.'); return showAuth(); }
    stars = Math.max(1, Math.min(5, Math.round(Number(stars) || 0)));
    if (!stars) return;
    try {
      const res = await G.api('POST', '/api/rate', { scene, stars });
      const st = G.state;
      if (st) {
        if (!st.ratingMine) st.ratingMine = {};
        st.ratingMine[scene] = stars;
        if (!Array.isArray(st.ratings)) st.ratings = [];
        const i = st.ratings.findIndex(r => r.scene === scene);
        const entry = { scene, count: res.count, avg: res.avg };
        if (i >= 0) st.ratings[i] = entry; else st.ratings.push(entry);
      }
      const labels = ['', 'Yomon', 'O‘rtacha', 'Yaxshi', 'Juda zo‘r', 'A’lo!'];
      G.toast(`★ ${stars}/5 — ${labels[stars]} (o‘rtacha ${Number(res.avg).toFixed(1)}, ${res.count} ovoz)`);
      paint();
      if (window.onRatingsChanged) window.onRatingsChanged();
    } catch (e) { G.toast(e.message); }
  }
  window.submitRating = submitRating;

  async function toggleSaved(scene) {
    if (!G.user) { G.toast('Saqlash uchun avval hisobingizga kiring.'); return showAuth(); }
    try {
      const res = await G.api('POST', '/api/saved/toggle', { scene });
      if (G.state) G.state.saved = res.list;
      G.toast(res.saved ? 'Saqlanganlarga qo‘shildi!' : 'Saqlanganlardan olib tashlandi.');
      paint();
      if (window.onRatingsChanged) window.onRatingsChanged();
    } catch (e) { G.toast(e.message); }
  }
  window.toggleSaved = toggleSaved;

  // ---------- header / paint ----------
  function paintHeader() {
    el('account').textContent = G.user ? '@' + G.user.username : 'Kirish';
    el('profileLink').hidden = !G.user;
    el('adminNav').hidden = !G.isAdmin();
    el('notifBtn').hidden = !G.user;
    const n = G.state ? Number(G.state.unread || 0) : 0;
    const c = el('notifCount');
    c.hidden = n <= 0;
    c.textContent = n > 99 ? '99+' : String(n);
  }

  function paint() {
    paintHeader();
    for (const chip of document.querySelectorAll('.rate-chip')) {
      const scene = chip.dataset.scene;
      const info = window.getRatingInfo(scene);
      chip.classList.toggle('unrated', info.count === 0);
      chip.innerHTML = info.count > 0
        ? `<b>★</b> ${info.avg.toFixed(1)} <span style="opacity:.68;font-weight:400">(${info.count})</span>`
        : `☆ Baholash`;
    }
    for (const sc of document.querySelectorAll('.save-chip')) {
      const on = window.isSceneSaved(sc.dataset.scene);
      sc.classList.toggle('on', on);
      sc.textContent = on ? '♥' : '♡';
      sc.title = on ? 'Saqlangan' : 'Saqlash';
    }
    const modalSave = el('modalSave');
    if (modalSave) {
      const on = window.isSceneSaved(current());
      modalSave.classList.toggle('on', on);
      modalSave.textContent = on ? '♥ Saqlangan' : '♡ Saqlash';
    }
    const bar = el('modalStars');
    if (bar) {
      const info = window.getRatingInfo(current());
      const activeVal = info.mine || Math.round(info.avg);
      bar.querySelectorAll('.st').forEach(btn => {
        const val = Number(btn.dataset.val);
        btn.classList.toggle('on', val <= activeVal);
        btn.setAttribute('aria-pressed', String(val === info.mine));
      });
      const avgEl = bar.querySelector('.avg');
      if (avgEl) avgEl.textContent = info.count > 0 ? `${info.avg.toFixed(1)} (${info.count})` : 'Baholang';
    }
    el('commentLink').textContent = 'Izohlar ' + ((G.state && G.state.commentsCount && G.state.commentsCount[current()]) || 0);
    paintRename();
  }
  window.paint = paint;

  // ---------- auth ----------
  function showAuth(create = false) {
    signup = create;
    el('alertAuth').textContent = '';
    el('authForm').hidden = !!G.user;
    el('profile').hidden = !G.user;
    el('authTitle').textContent = G.user ? '@' + G.user.username : create ? 'Ro‘yxatdan o‘tish' : 'Kirish';
    el('submitAuth').textContent = create ? 'Hisob yaratish' : 'Kirish';
    el('changeAuth').textContent = create ? 'Hisobim bor · Kirish' : 'Ro‘yxatdan o‘tish';
    el('repeat').hidden = !create;
    el('again').required = create;
    el('password').autocomplete = create ? 'new-password' : 'current-password';
    el('refNote').hidden = !(create && pendingRef);
    if (create && pendingRef) el('refNote').textContent = 'Taklif kodi: ' + pendingRef + ' — ro‘yxatdan o‘tgach hisobingiz qo‘shiladi.';
    if (G.user) {
      const st = G.state || {};
      const savedN = Array.isArray(st.saved) ? st.saved.length : 0;
      el('activity').textContent = `${savedN} ta sahna saqlangan. To‘liq statistika profil sahifasida.`;
    }
    if (!el('auth').open) el('auth').showModal();
  }
  window.requireAuth = showAuth;

  async function migrateLocal(username) {
    try {
      const done = JSON.parse(localStorage.getItem('garden.migrated.v2') || '{}');
      if (done[username.toLowerCase()]) return;
      const oldRatings = JSON.parse(localStorage.getItem('garden.ratings.v2') || '{}') || {};
      const oldSaved = JSON.parse(localStorage.getItem('garden.saved.v1') || '{}') || {};
      const uk = username.toLowerCase();
      const ratings = {};
      for (const [scene, map] of Object.entries(oldRatings)) {
        if (map && typeof map === 'object' && map[uk] != null) ratings[scene] = map[uk];
      }
      const saved = Array.isArray(oldSaved[uk]) ? oldSaved[uk] : [];
      done[uk] = true;
      localStorage.setItem('garden.migrated.v2', JSON.stringify(done));
      if (!Object.keys(ratings).length && !saved.length) return;
      const res = await G.api('POST', '/api/import-local', { ratings, saved });
      if (res.state) G.state = res.state;
      if (res.importedRatings || res.importedSaved) {
        G.toast(`Eski brauzer ma’lumotlari saqlandi: ${res.importedRatings} baho, ${res.importedSaved} saqlangan.`);
      }
    } catch {}
  }

  el('account').onclick = () => showAuth();
  el('changeAuth').onclick = () => showAuth(!signup);
  el('authForm').onsubmit = async e => {
    e.preventDefault();
    const pass = el('password').value;
    if (signup && pass !== el('again').value) { el('alertAuth').textContent = 'Parollar mos emas.'; return; }
    el('submitAuth').disabled = true;
    try {
      const body = { username: el('username').value.trim(), pass };
      if (signup && pendingRef) body.ref = pendingRef;
      const r = await G.api('POST', signup ? '/api/register' : '/api/login', body);
      el('authForm').reset();
      el('auth').close();
      if (signup) {
        pendingRef = '';
        try { sessionStorage.removeItem('garden.ref'); } catch {}
        if (new URLSearchParams(location.search).get('ref')) history.replaceState(null, '', location.pathname + location.hash);
      }
      G.setSession(r.token, r.state);
      paint();
      if (window.onRatingsChanged) window.onRatingsChanged();
      await migrateLocal(r.user.username);
      G.refreshState();
      G.toast(signup ? 'Hisob yaratildi. Xush kelibsiz, @' + r.user.username + '!' : 'Xush kelibsiz, @' + r.user.username + '!');
    } catch (err) {
      el('alertAuth').textContent = err.message;
    } finally { el('submitAuth').disabled = false; }
  };
  el('logout').onclick = async () => {
    try { await G.api('POST', '/api/logout'); } catch {}
    G.clearSession();
    el('auth').close();
    await G.refreshState();
    paint();
    if (window.onRatingsChanged) window.onRatingsChanged();
    G.toast('Hisobdan chiqdingiz.');
  };

  // ---------- notifications ----------
  function fmtWhen(ts) {
    try { return new Date(ts).toLocaleString('uz-UZ', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
    catch { return new Date(ts).toLocaleString(); }
  }

  function renderNotifications() {
    const list = el('notifList');
    const rows = (G.state && G.state.notifications) || [];
    if (!rows.length) { list.innerHTML = '<p class="notif-empty">Hali bildirishnomalar yo‘q.</p>'; return; }
    list.innerHTML = rows.map(n => `<button type="button" class="notif-item ${n.read_at ? '' : 'unread'}" data-nid="${n.id}" data-link="${G.esc(n.link || '')}">
      <b>${G.esc(n.title)}</b>${n.body ? `<span>${G.esc(n.body)}</span>` : ''}<time>${G.esc(fmtWhen(n.created_at))}</time></button>`).join('');
  }

  async function markRead(id) {
    try {
      const res = await G.api('POST', '/api/notifications/read', id ? { id } : { all: true });
      const st = G.state;
      if (st) {
        st.unread = res.unread;
        if (st.me) st.me.unread = res.unread;
        for (const n of st.notifications || []) if (!id || n.id === id) n.read_at = n.read_at || Date.now();
      }
      paintHeader();
      renderNotifications();
    } catch (e) { G.toast(e.message); }
  }

  el('notifBtn').onclick = () => { renderNotifications(); if (!el('notif').open) el('notif').showModal(); };
  el('notifReadAll').onclick = () => markRead(null);
  el('notifList').addEventListener('click', async e => {
    const item = e.target.closest('.notif-item');
    if (!item) return;
    const nid = Number(item.dataset.nid);
    await markRead(nid);
    const link = item.dataset.link || '';
    el('notif').close();
    if (!link) return;
    if (link.startsWith('/index.html')) {
      const hash = link.split('#')[1] || '';
      if (hash) location.hash = hash;
    } else if (link.startsWith('/profile')) {
      location.href = 'profile/' + (link.includes('#') ? '#' + link.split('#')[1] : '');
    } else if (link.startsWith('/admin.html')) {
      location.href = 'admin.html' + (link.includes('#') ? '#' + link.split('#')[1] : '');
    } else if (/^https?:\/\//.test(link)) {
      location.href = link;
    } else {
      location.href = link;
    }
  });

  // ---------- comments & global chat (shared, real-time) ----------
  function thread(panel, chat) {
    panel.insertAdjacentHTML('beforeend', '<p class="hint">Yozganlaringiz hammaga ko‘rinadi.</p><button class="more" hidden>Avvalgilarini ko‘rish</button><div class="log" aria-live="polite"></div><form class="row"><input class="post" maxlength="800" required placeholder="' + (chat ? 'Xabar yozing…' : 'Izoh qoldiring…') + '"><button class="send">Yuborish</button></form><div role="status" class="feedback"></div>');
    const log = panel.querySelector('.log');
    const form = panel.querySelector('form');
    const field = form.querySelector('input');
    const notice = panel.querySelector('.feedback');
    const more = panel.querySelector('.more');
    let version = 0, rows = [], key = '', older = false;
    const active = () => chat ? el('chat').open : view.open;

    function draw(stick) {
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 50;
      log.replaceChildren();
      if (!rows.length) log.textContent = chat ? 'Hali xabarlar yo‘q.' : 'Birinchi izohni yozing.';
      for (const r of rows) {
        const d = document.createElement('div'), b = document.createElement('b'), when = document.createElement('time'), p = document.createElement('p');
        d.className = 'msg';
        b.textContent = '@' + r.name;
        p.textContent = r.body;
        when.textContent = fmtWhen(r.created_at);
        if (+r.mine) {
          const del = document.createElement('button');
          del.type = 'button';
          del.textContent = 'O‘chirish';
          del.onclick = async () => {
            if (!confirm('O‘chirilsinmi?')) return;
            try { await G.api('DELETE', '/api/comments/' + r.id); rows = rows.filter(a => a.id !== r.id); draw(false); await load(); G.refreshState(); }
            catch (err) { notice.textContent = err.message; }
          };
          d.append(del);
        }
        d.append(b, when, p);
        log.append(d);
      }
      if (stick || nearBottom) log.scrollTop = log.scrollHeight;
    }

    async function load(stick = false, back = false) {
      if (!active()) return;
      const scene = chat ? 'global' : current();
      const id = ++version;
      if (scene !== key) { rows = []; key = scene; field.value = ''; log.textContent = 'Yuklanmoqda…'; more.hidden = true; older = false; stick = true; }
      try {
        const q = '/api/comments?scene=' + encodeURIComponent(scene) + (back && rows[0] ? '&before=' + rows[0].id : '');
        const data = await G.api('GET', q);
        if (id !== version) return;
        const prev = JSON.stringify(rows), height = log.scrollHeight;
        if (back) { rows = data.concat(rows); older = true; }
        else rows = older && data.length === 60 ? rows.filter(x => x.id < data[0].id).concat(data) : data;
        if (back || !older) more.hidden = data.length < 60;
        if (prev !== JSON.stringify(rows) || stick || log.textContent === 'Yuklanmoqda…') draw(stick);
        if (back) log.scrollTop = log.scrollHeight - height;
        if (notice.dataset.error === 'read') notice.textContent = '';
      } catch (err) { notice.dataset.error = 'read'; notice.textContent = err.message; }
    }
    more.onclick = () => load(false, true);
    form.onsubmit = async e => {
      e.preventDefault();
      if (!G.user) return showAuth();
      if (!field.value.trim()) return;
      const button = form.querySelector('button');
      button.disabled = true;
      notice.textContent = '';
      try {
        await G.api('POST', '/api/comments', { scene: key, body: field.value.trim() });
        field.value = '';
        await load(true);
        G.refreshState();
      } catch (err) { notice.dataset.error = 'post'; notice.textContent = err.message; }
      finally { button.disabled = false; }
    };
    return load;
  }

  const comments = thread(el('comments'), false);
  const chatFeed = thread(el('chat'), true);
  el('chatOpen').onclick = () => { el('chat').showModal(); chatFeed(true); };

  // ---------- rename voting panel ----------
  let historyKey = '';
  let historyReq = null;

  function fmtLeft(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = String(Math.floor(s / 3600)).padStart(2, '0');
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const sec = String(s % 60).padStart(2, '0');
    return `⏱ ${h}:${m}:${sec}`;
  }

  function paintRename() {
    const panel = el('renamePanel');
    if (!panel) return;
    const active = view && view.open;
    const objKey = currentObj();
    const valid = active && !!objKey;
    panel.hidden = !valid;
    if (!valid) return;

    const st = G.state;
    const fallback = window.currentFallbackName ? window.currentFallbackName() : '';
    const cur = (st && st.names && st.names[objKey]) || fallback || '—';
    el('renameCurrent').textContent = cur;

    const rounds = ((st && st.rounds) || []).filter(r => r.obj_key === objKey);
    const openRound = rounds.find(r => r.status === 'open');
    const tiedRound = rounds.find(r => r.status === 'tied');
    const closedRound = rounds.find(r => r.status === 'closed');
    const round = openRound || tiedRound || closedRound;
    const timer = el('renameTimer');
    const box = el('renameRound');
    const form = el('proposeForm');

    if (tiedRound) {
      timer.dataset.end = '';
      timer.classList.add('ended');
      timer.textContent = 'Ovozlar teng';
    } else if (openRound) {
      timer.dataset.end = String(openRound.ends_at);
      timer.classList.remove('ended');
      timer.textContent = fmtLeft(openRound.ends_at - G.serverNow());
    } else if (closedRound) {
      timer.dataset.end = '';
      timer.classList.add('ended');
      timer.textContent = 'Yakunlangan';
    } else {
      timer.dataset.end = '';
      timer.classList.remove('ended');
      timer.textContent = 'Yangi ovoz berish';
    }

    form.hidden = !!tiedRound;

    if (!round) {
      box.innerHTML = '<p class="rename-note">Bu obyekt uchun hozircha ovoz berish yo‘q. Yangi nom taklif qiling — 24 soatlik ovoz berish boshlanadi. G‘olib nom avtomatik o‘rnatiladi.</p>';
    } else {
      const proposals = round.proposals || [];
      const myVote = round.my_vote || null;
      const totalVotes = proposals.reduce((s, p) => s + Number(p.votes || 0), 0);
      let html = '';
      if (round.status === 'open') {
        html += `<p class="rename-note">Ovoz berish 24 soat davom etadi. Har bir foydalanuvchi bu obyekt uchun faqat bir marta ovoz beradi. Jami ovoz: <b>${totalVotes}</b></p>`;
        if (!proposals.length) html += '<p class="rename-note">Hali taklif yo‘q. Birinchi bo‘lib nom taklif qiling.</p>';
        for (const p of proposals) {
          const isMineVote = myVote === p.id;
          let btn;
          if (myVote) {
            btn = `<button type="button" class="vote-btn ${isMineVote ? 'voted' : ''}" disabled>${isMineVote ? '✓ Sizning ovozingiz' : 'Ovoz berilgan'}</button>`;
          } else {
            btn = `<button type="button" class="vote-btn" data-proposal="${p.id}">Ovoz berish</button>`;
          }
          html += `<div class="proposal"><span class="p-name">${G.esc(p.name)}</span><span class="p-by">@${G.esc(p.username)}</span><span class="p-votes">${p.votes} ovoz</span>${btn}</div>`;
        }
      } else if (round.status === 'tied') {
        html += '<p class="rename-note">⏳ Ovozlar teng bo‘ldi. G‘olib nomni admin tanlaydi. Yangi taklif tenglik hal bo‘lgach qo‘shiladi.</p>';
        for (const p of proposals) {
          html += `<div class="proposal"><span class="p-name">${G.esc(p.name)}</span><span class="p-by">@${G.esc(p.username)}</span><span class="p-votes">${p.votes} ovoz</span></div>`;
        }
      } else {
        const winner = proposals.find(p => p.id === round.winner_proposal_id);
        if (winner) {
          html += `<p class="rename-note">🏆 G‘olib nom: <b>${G.esc(winner.name)}</b> (${winner.votes} ovoz). Nom barcha sahifalarda yangilandi.</p>`;
          html += `<div class="proposal won"><span class="p-name">${G.esc(winner.name)}</span><span class="p-by">@${G.esc(winner.username)}</span><span class="p-votes">${winner.votes} ovoz</span></div>`;
        } else {
          html += '<p class="rename-note">Ovoz berish yakunlandi. Nom o‘zgartirilmadi. Yangi nom taklif qilib, yangi ovoz berishni boshlashingiz mumkin.</p>';
        }
      }
      box.innerHTML = html;
    }

    // Name history (loaded once per state change / object).
    const hKey = objKey + '|' + (closedRound ? closedRound.id : 0) + '|' + rounds.length;
    if (hKey !== historyKey) { historyKey = hKey; loadNameHistory(objKey); }
  }

  async function loadNameHistory(objKey) {
    const box = el('renameHistory');
    if (!box) return;
    try {
      const rows = await G.api('GET', '/api/names/history?objKey=' + encodeURIComponent(objKey));
      if (currentObj() !== objKey) return;
      if (!rows.length) { box.innerHTML = '<p class="rename-note">Hali nom o‘zgartirilmagan.</p>'; return; }
      box.innerHTML = rows.slice(0, 8).map(h =>
        `<p>"${G.esc(h.old_name || '—')}" → <b>${G.esc(h.new_name)}</b> · ${G.esc(fmtWhen(h.created_at))}${h.decided_by_name ? ' · admin @' + G.esc(h.decided_by_name) : ''}</p>`
      ).join('');
    } catch { box.innerHTML = ''; }
  }

  function tickRenameTimer() {
    const t = el('renameTimer');
    if (!t) return;
    const end = Number(t.dataset.end || 0);
    if (!end) return;
    const left = end - G.serverNow();
    if (left <= 0) {
      t.textContent = 'Yakunlanmoqda…';
      t.classList.add('ended');
      if (!tickRenameTimer._req || Date.now() - tickRenameTimer._req > 4000) {
        tickRenameTimer._req = Date.now();
        G.scheduleRefresh(700);
      }
      return;
    }
    t.classList.remove('ended');
    t.textContent = fmtLeft(left);
  }
  setInterval(tickRenameTimer, 1000);

  document.addEventListener('click', async e => {
    const voteBtn = e.target.closest('.vote-btn[data-proposal]');
    if (voteBtn) {
      e.preventDefault();
      if (!G.user) { G.toast('Ovoz berish uchun avval hisobingizga kiring.'); return showAuth(); }
      voteBtn.disabled = true;
      try {
        await G.api('POST', '/api/names/vote', { proposalId: Number(voteBtn.dataset.proposal) });
        G.toast('Ovozingiz qabul qilindi!');
      } catch (err) { G.toast(err.message); }
      await G.refreshState();
      return;
    }

    const starBtn = e.target.closest('.rate-pop button');
    if (starBtn) {
      e.preventDefault(); e.stopPropagation();
      const scene = starBtn.closest('.rate-pop').dataset.scene;
      const val = Number(starBtn.dataset.val);
      closePop();
      window.submitRating(scene, val);
      return;
    }
    const saveBtn = e.target.closest('.save-chip');
    if (saveBtn) {
      e.preventDefault(); e.stopPropagation();
      window.toggleSaved(saveBtn.dataset.scene);
      return;
    }
    const chip = e.target.closest('.rate-chip');
    if (chip) {
      e.preventDefault(); e.stopPropagation();
      if (!G.user) { G.toast('Baholash uchun avval hisobingizga kiring.'); return showAuth(); }
      const same = openPop && openPop.dataset.scene === chip.dataset.scene;
      closePop();
      if (same) return;
      const scene = chip.dataset.scene;
      const info = window.getRatingInfo(scene);
      const pop = document.createElement('div');
      pop.className = 'rate-pop';
      pop.dataset.scene = scene;
      for (let s = 1; s <= 5; s++) {
        const b = document.createElement('button');
        b.type = 'button'; b.dataset.val = s; b.textContent = '★';
        b.setAttribute('aria-label', `${s} yulduz`);
        if (s <= (info.mine || 0)) b.classList.add('on');
        pop.append(b);
      }
      chip.closest('article').append(pop);
      openPop = pop;
      return;
    }
    if (openPop && !e.target.closest('.rate-pop')) closePop();

    const modalSt = e.target.closest('#modalStars .st');
    if (modalSt) window.submitRating(current(), Number(modalSt.dataset.val));
  });

  let openPop = null;
  function closePop() { if (openPop) { openPop.remove(); openPop = null; } }

  document.addEventListener('mouseover', e => {
    const st = e.target.closest('#modalStars .st');
    if (!st) return;
    const val = Number(st.dataset.val);
    st.closest('#modalStars').querySelectorAll('.st').forEach(b => b.classList.toggle('hov', Number(b.dataset.val) <= val));
  });
  document.addEventListener('mouseout', e => {
    const bar = e.target.closest('#modalStars');
    if (bar && !bar.contains(e.relatedTarget)) bar.querySelectorAll('.st').forEach(b => b.classList.remove('hov'));
  });

  el('proposeForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!G.user) { G.toast('Nom taklif qilish uchun avval hisobingizga kiring.'); return showAuth(); }
    const input = el('proposeInput');
    const name = input.value.trim();
    if ([...name].length < 2) { G.toast('Nom kamida 2 belgidan iborat bo‘lsin.'); return; }
    const objKey = currentObj();
    if (!objKey) return;
    const btn = e.submitter || el('proposeForm').querySelector('button');
    if (btn) btn.disabled = true;
    try {
      await G.api('POST', '/api/names/propose', { objKey, name });
      input.value = '';
      G.toast('Taklifingiz qabul qilindi. Ovoz berish 24 soat davom etadi.');
      await G.refreshState();
      paintRename();
    } catch (err) { G.toast(err.message); }
    finally { if (btn) btn.disabled = false; }
  });

  // ---------- MP4 export (logged-in users only) ----------
  let isRecording = false;
  function downloadVideo() {
    if (!G.user) { G.toast('MP4 yuklab olish uchun avval kiring yoki ro‘yxatdan o‘ting.'); return showAuth(); }
    if (isRecording) return;
    const btn = el('mp4Btn');
    let canvas = null;
    try { canvas = frame.contentDocument && frame.contentDocument.querySelector('canvas'); } catch {}
    if (!canvas || !canvas.captureStream || typeof MediaRecorder === 'undefined') {
      G.toast('Brauzeringiz video yozishni qo‘llab-quvvatlamaydi.');
      return;
    }
    const mimeCandidates = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mime = mimeCandidates.find(m => MediaRecorder.isTypeSupported(m)) || '';
    const isMp4 = mime.startsWith('video/mp4');
    const ext = isMp4 ? 'mp4' : 'webm';
    const stream = canvas.captureStream(30);
    let rec;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6000000 } : { videoBitsPerSecond: 6000000 }); }
    catch { rec = new MediaRecorder(stream); }
    const chunks = [];
    isRecording = true;
    if (btn) { btn.classList.add('rec'); btn.disabled = true; }
    let left = 6;
    const tick = () => { if (btn) btn.textContent = `● ${left}s…`; };
    tick();
    const iv = setInterval(() => { left--; if (left > 0) tick(); }, 1000);
    rec.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    rec.onstop = () => {
      clearInterval(iv);
      isRecording = false;
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(chunks, { type: rec.mimeType || (isMp4 ? 'video/mp4' : 'video/webm') });
      const rawName = (el('name').textContent || 'zarralar').split('·')[0].trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'zarralar';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${rawName}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      if (btn) { btn.classList.remove('rec'); btn.disabled = false; btn.textContent = '↓ MP4'; }
      G.toast(isMp4 ? 'MP4 video yuklab olindi!' : 'Video yuklab olindi (.webm — brauzer MP4 yozishni qo‘llamaydi).');
    };
    rec.start();
    setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, 6000);
  }
  el('modalSave')?.addEventListener('click', () => window.toggleSaved(current()));
  el('mp4Btn')?.addEventListener('click', downloadVideo);
  el('commentLink').onclick = () => el('comments').scrollIntoView({ behavior: 'smooth' });

  // ---------- real-time wiring ----------
  G.on('state', () => { paint(); });
  G.on('rating', () => { paint(); if (window.onRatingsChanged) window.onRatingsChanged(); });
  G.on('unread', paintHeader);
  G.on('comment', d => {
    G.scheduleRefresh(150);
    if (d && d.any) {
      if (el('chat').open) chatFeed(true);
      if (view.open) comments(true);
      return;
    }
    if (el('chat').open && (d.scene === 'global')) chatFeed(true);
    if (view.open && d.scene === current()) comments(true);
  });
  G.on('notification', d => {
    paintHeader();
    if (d && d.notification) G.toast('🔔 ' + d.notification.title);
    if (el('notif').open) renderNotifications();
  });
  G.on('role', () => { paintHeader(); });
  G.on('name', d => {
    if (!view.open) return;
    if (d && d.any) { comments(true); historyKey = ''; paintRename(); return; }
    if (d && d.objKey === currentObj()) { comments(true); historyKey = ''; paintRename(); }
  });

  window.updateThread = () => {
    paint();
    if (view.open) {
      view.scrollTop = 0;
      comments(true);
      historyKey = '';
      paintRename();
    }
  };

  paint();
  G.init();
  setInterval(() => { if (!document.hidden) G.scheduleRefresh(0); }, 15000);
})();
