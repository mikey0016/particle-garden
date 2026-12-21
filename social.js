'use strict';
const endpoint = location.hostname === '127.0.0.1' ? 'http://127.0.0.1:9174/garden.php' : 'https://zarralar.vilipay.uz/garden.php';
const sessionKey = 'garden.session.v1';
const LOCAL_RATE_KEY = 'garden.ratings.v1';
const LOCAL_MY_RATE_KEY = 'garden.myratings.v1';
let user = null, stats = {}, counts = {}, signup = false, seq = 0;

function readJson(k, fb) { try { return JSON.parse(localStorage.getItem(k) || 'null') || fb; } catch { return fb; } }
function writeJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
let localStats = readJson(LOCAL_RATE_KEY, {});
let myRatings = readJson(LOCAL_MY_RATE_KEY, {});
let serverRatings = {}; // scene -> { avg, count, mine }

const current = () => window.currentSceneKey ? window.currentSceneKey() : (modes[k] + '/' + num);

function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.textContent = msg;
  clearTimeout(toast._tm);
  toast._tm = setTimeout(() => t.remove(), 2600);
}

async function api(op, args = {}) {
  const token = sessionStorage.getItem(sessionKey) || '';
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, token, ...args }),
      signal: AbortSignal.timeout(12000)
    });
  } catch { throw Error('Server bilan aloqa yo‘q. Qayta urinib ko‘ring.'); }
  const result = await response.json().catch(() => ({ error: 'Server javob bermadi.' }));
  if (response.status === 401) { sessionStorage.removeItem(sessionKey); user = null; paint(); showAuth(); }
  if (result.error) throw Error(result.error);
  return result;
}

// Get combined 1-5 star rating info for any scene key (e.g. "particles/6" or "custom/c123")
window.getRatingInfo = function (scene) {
  const sr = serverRatings[scene];
  if (sr && sr.count > 0) return { avg: Number(sr.avg), count: Number(sr.count), mine: Number(sr.mine || myRatings[scene] || 0) };
  const ls = localStats[scene];
  if (ls && ls.count > 0) return { avg: ls.sum / ls.count, count: ls.count, mine: Number(myRatings[scene] || 0) };
  // Fallback legacy like counts as gentle 5-star indicator if present
  const old = stats[scene];
  if (old && Number(old.likes) > 0) return { avg: 5.0, count: Number(old.likes), mine: old.mine ? 5 : 0 };
  return { avg: 0, count: 0, mine: Number(myRatings[scene] || 0) };
};

window.submitRating = async function (scene, stars) {
  stars = Math.max(1, Math.min(5, Math.round(Number(stars) || 0)));
  if (!stars) return;
  const prevMine = Number(myRatings[scene] || 0);
  // Save optimistically locally so UI responds immediately even without login/backend upgrade
  const cur = localStats[scene] || { sum: 0, count: 0 };
  if (prevMine > 0) {
    cur.sum = Math.max(0, cur.sum - prevMine) + stars;
  } else {
    cur.sum += stars;
    cur.count += 1;
  }
  localStats[scene] = cur;
  myRatings[scene] = stars;
  writeJson(LOCAL_RATE_KEY, localStats);
  writeJson(LOCAL_MY_RATE_KEY, myRatings);

  const labels = ['', 'Yomon', 'O‘rtacha', 'Yaxshi', 'Juda zo‘r', 'A’lo!'];
  toast(`★ ${stars}/5 — ${labels[stars]}`);

  // Sync to backend server silently when logged in (works cleanly once garden.php supports 'rate')
  if (user) {
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'rate', token: sessionStorage.getItem(sessionKey) || '', scene, stars }),
        signal: AbortSignal.timeout(8000)
      });
      const j = await r.json().catch(() => ({}));
      if (j && typeof j.avg === 'number') {
        serverRatings[scene] = { avg: j.avg, count: j.count, mine: stars };
      }
    } catch {}
  }

  paint();
  if (window.onRatingsChanged) window.onRatingsChanged();
};

function paint() {
  el('account').textContent = user ? '@' + user.name : 'Kirish';
  // Update gallery card rating chips
  for (const chip of document.querySelectorAll('.rate-chip')) {
    const scene = chip.dataset.scene;
    const info = window.getRatingInfo(scene);
    chip.classList.toggle('unrated', info.count === 0);
    chip.innerHTML = info.count > 0
      ? `<b>★</b> ${info.avg.toFixed(1)} <span style="opacity:.68;font-weight:400">(${info.count})</span>`
      : `☆ Baholash`;
  }
  // Update modal 5-star bar
  const bar = document.getElementById('modalStars');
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
  el('commentLink').textContent = 'Izohlar ' + (counts[current()] || 0);
}

// Inline card rating popover
let openPop = null;
function closePop() { if (openPop) { openPop.remove(); openPop = null; } }
document.addEventListener('click', e => {
  const starBtn = e.target.closest('.rate-pop button');
  if (starBtn) {
    e.preventDefault(); e.stopPropagation();
    const pop = starBtn.closest('.rate-pop');
    const scene = pop.dataset.scene;
    const val = Number(starBtn.dataset.val);
    closePop();
    window.submitRating(scene, val);
    return;
  }
  const chip = e.target.closest('.rate-chip');
  if (chip) {
    e.preventDefault(); e.stopPropagation();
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
      b.type = 'button';
      b.dataset.val = s;
      b.textContent = '★';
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
  if (modalSt) {
    window.submitRating(current(), Number(modalSt.dataset.val));
  }
});
document.addEventListener('mouseover', e => {
  const st = e.target.closest('#modalStars .st');
  if (!st) return;
  const v = Number(st.dataset.val);
  st.closest('#modalStars').querySelectorAll('.st').forEach(b => b.classList.toggle('hov', Number(b.dataset.val) <= v));
});
document.addEventListener('mouseout', e => {
  const bar = e.target.closest('#modalStars');
  if (bar && !bar.contains(e.relatedTarget)) {
    bar.querySelectorAll('.st').forEach(b => b.classList.remove('hov'));
  }
});

async function refresh() {
  const id = ++seq, r = await api('stats'); if (seq !== id) return;
  user = r.me || null;
  stats = Object.fromEntries((r.stats || []).map(s => [s.scene, s]));
  counts = Object.fromEntries((r.counts || []).map(s => [s.scene, s.n]));
  if (Array.isArray(r.ratings)) {
    serverRatings = Object.fromEntries(r.ratings.map(x => [x.scene, x]));
  }
  paint();
  if (window.onRatingsChanged) window.onRatingsChanged();
}

function showAuth(create = false) {
  signup = create; el('alertAuth').textContent = ''; el('authForm').hidden = !!user; el('profile').hidden = !user;
  el('authTitle').textContent = user ? '@' + user.name : create ? 'Ro‘yxatdan o‘tish' : 'Kirish';
  el('submitAuth').textContent = create ? 'Hisob yaratish' : 'Kirish';
  el('changeAuth').textContent = create ? 'Hisobim bor · Kirish' : 'Ro‘yxatdan o‘tish';
  el('repeat').hidden = !create; el('again').required = create;
  el('password').autocomplete = create ? 'new-password' : 'current-password';
  el('activity').textContent = Object.keys(myRatings).length + ' ta sahnani baholagansiz.';
  if (!el('auth').open) el('auth').showModal();
}
el('account').onclick = () => showAuth();
el('changeAuth').onclick = () => showAuth(!signup);
el('authForm').onsubmit = async e => {
  e.preventDefault(); let pass = el('password').value;
  if (signup && pass !== el('again').value) { el('alertAuth').textContent = 'Parollar mos emas.'; return; }
  el('submitAuth').disabled = true;
  try {
    const r = await api(signup ? 'register' : 'login', { name: el('username').value.trim(), pass });
    sessionStorage.setItem(sessionKey, r.token); user = { name: r.name }; e.target.reset(); el('auth').close(); paint(); await refresh(); poll();
  } catch (err) { el('alertAuth').textContent = err.message; } finally { el('submitAuth').disabled = false; }
};
el('logout').onclick = async () => {
  try { await api('logout'); sessionStorage.removeItem(sessionKey); user = null; el('auth').close(); await refresh(); poll(); }
  catch (err) { el('alertAuth').textContent = err.message; }
};

function thread(panel, chat) {
  panel.insertAdjacentHTML('beforeend', '<p class="hint">Yozganlaringiz hammaga ko‘rinadi.</p><button class="more" hidden>Avvalgilarini ko‘rish</button><div class="log" aria-live="polite"></div><form class="row"><input class="post" maxlength="800" required placeholder="' + (chat ? 'Xabar yozing…' : 'Izoh qoldiring…') + '"><button class="send">Yuborish</button></form><div role="status" class="feedback"></div>');
  let log = panel.querySelector('.log'), form = panel.querySelector('form'), field = form.querySelector('input'), notice = panel.querySelector('.feedback'), more = panel.querySelector('.more'), version = 0, rows = [], key = '', older = false;
  const active = () => chat ? el('chat').open : v.open;
  function draw(stick) {
    let nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 50;
    log.replaceChildren();
    if (!rows.length) log.textContent = chat ? 'Hali xabarlar yo‘q.' : 'Birinchi izohni yozing.';
    for (let r of rows) {
      let d = document.createElement('div'), b = document.createElement('b'), when = document.createElement('time'), p = document.createElement('p');
      d.className = 'msg'; b.textContent = '@' + r.name; p.textContent = r.body; when.textContent = new Date(r.created * 1000).toLocaleString('uz-UZ', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      if (+r.mine) {
        let del = document.createElement('button'); del.textContent = 'O‘chirish';
        del.onclick = async () => {
          if (confirm('O‘chirilsinmi?')) try { await api('delete', { scene: key, id: r.id }); rows = rows.filter(a => a.id !== r.id); draw(false); await load(); await refresh(); } catch (err) { notice.textContent = err.message; }
        };
        d.append(del);
      }
      d.append(b, when, p); log.append(d);
    }
    if (stick || nearBottom) log.scrollTop = log.scrollHeight;
  }
  async function load(stick = false, back = false) {
    if (!active()) return;
    let scene = chat ? 'global' : current(), id = ++version;
    if (scene !== key) { rows = []; key = scene; field.value = ''; log.textContent = 'Yuklanmoqda…'; more.hidden = true; older = false; stick = true; }
    try {
      let data = await api('read', { scene, ...(back ? { before: rows[0]?.id } : {}) }); if (id !== version) return;
      let prev = JSON.stringify(rows), height = log.scrollHeight;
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
    e.preventDefault(); if (!user) return showAuth(); if (!field.value.trim()) return;
    let button = form.querySelector('button'); button.disabled = true; notice.textContent = '';
    try { await api('post', { scene: key, body: field.value.trim() }); field.value = ''; await load(true); await refresh(); }
    catch (err) { notice.dataset.error = 'post'; notice.textContent = err.message; } finally { button.disabled = false; }
  };
  return load;
}

const comments = thread(el('comments'), false), chatFeed = thread(el('chat'), true);
function poll() { if (document.hidden) return; if (el('chat').open) chatFeed(); else if (v.open) comments(); }
window.updateThread = () => { paint(); if (v.open) { v.scrollTop = 0; comments(true); } };
window.paint = paint;
el('commentLink').onclick = () => el('comments').scrollIntoView({ behavior: 'smooth' });
el('chatOpen').onclick = () => { el('chat').showModal(); chatFeed(true); };
window.updateThread(); refresh().catch(e => { el('account').title = e.message; });
setInterval(poll, 3000);
setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 15000);
