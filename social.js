'use strict';
const endpoint = location.hostname === '127.0.0.1' ? 'http://127.0.0.1:9174/garden.php' : 'https://zarralar.vilipay.uz/garden.php';
const sessionKey = 'garden.session.v1';
const ADMIN_USER = 'admin_zarralar';
const LOCAL_RATE_KEY = 'garden.ratings.v2';
const LOCAL_SAVED_KEY = 'garden.saved.v1';
let user = null, stats = {}, counts = {}, signup = false, seq = 0;

function readJson(k, fb) { try { return JSON.parse(localStorage.getItem(k) || 'null') || fb; } catch { return fb; } }
function writeJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
// Per-user ratings: { [scene]: { [username]: stars } }
let allUserRatings = readJson(LOCAL_RATE_KEY, {});
// Per-user saved bookmarks: { [username]: [sceneKey, ...] }
let allSaved = readJson(LOCAL_SAVED_KEY, {});
let serverRatings = {};

const isAdmin = () => !!(user && String(user.name || '').toLowerCase() === ADMIN_USER);
const current = () => window.currentSceneKey ? window.currentSceneKey() : (modes[k] + '/' + num);

function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.textContent = msg;
  clearTimeout(toast._tm);
  toast._tm = setTimeout(() => t.remove(), 3000);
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

window.isSceneSaved = function (scene) {
  if (!user) return false;
  const list = allSaved[user.name.toLowerCase()] || [];
  return list.includes(scene);
};

window.toggleSaved = function (scene) {
  if (!user) { toast('Saqlash uchun avval hisobingizga kiring.'); return showAuth(); }
  const uk = user.name.toLowerCase();
  const set = new Set(allSaved[uk] || []);
  let on;
  if (set.has(scene)) { set.delete(scene); on = false; }
  else { set.add(scene); on = true; }
  allSaved[uk] = [...set];
  writeJson(LOCAL_SAVED_KEY, allSaved);
  toast(on ? 'Saqlanganlarga qo‘shildi!' : 'Saqlanganlardan olib tashlandi.');
  paint();
  if (window.onRatingsChanged) window.onRatingsChanged();
};

window.getRatingInfo = function (scene) {
  const sr = serverRatings[scene];
  if (sr && sr.count > 0) return { avg: Number(sr.avg), count: Number(sr.count), mine: Number(sr.mine || 0) };
  const map = allUserRatings[scene] || {};
  const vals = Object.values(map).map(Number).filter(v => v >= 1 && v <= 5);
  const mine = user ? Number(map[user.name.toLowerCase()] || 0) : 0;
  if (vals.length > 0) {
    const sum = vals.reduce((a, b) => a + b, 0);
    return { avg: sum / vals.length, count: vals.length, mine };
  }
  const old = stats[scene];
  if (old && Number(old.likes) > 0) return { avg: 5.0, count: Number(old.likes), mine: old.mine ? 5 : 0 };
  return { avg: 0, count: 0, mine };
};

window.submitRating = async function (scene, stars) {
  if (!user) { toast('Baholash uchun avval hisobingizga kiring.'); return showAuth(); }
  stars = Math.max(1, Math.min(5, Math.round(Number(stars) || 0)));
  if (!stars) return;
  const uk = user.name.toLowerCase();
  if (!allUserRatings[scene]) allUserRatings[scene] = {};
  allUserRatings[scene][uk] = stars;
  writeJson(LOCAL_RATE_KEY, allUserRatings);

  const labels = ['', 'Yomon', 'O‘rtacha', 'Yaxshi', 'Juda zo‘r', 'A’lo!'];
  toast(`★ ${stars}/5 — ${labels[stars]}`);

  // Silently sync to backend if garden.php has 'rate'
  try {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'rate', token: sessionStorage.getItem(sessionKey) || '', scene, stars }),
      signal: AbortSignal.timeout(8000)
    });
    const j = await r.json().catch(() => ({}));
    if (j && typeof j.avg === 'number') serverRatings[scene] = { avg: j.avg, count: j.count, mine: stars };
  } catch {}

  paint();
  if (window.onRatingsChanged) window.onRatingsChanged();
};

// MP4 / Video export (ONLY for logged-in users!)
let isRecording = false;
window.downloadVideo = function () {
  if (!user) { toast('MP4 yuklab olish uchun avval kiring yoki ro‘yxatdan o‘ting.'); return showAuth(); }
  if (isRecording) return;
  const btn = document.getElementById('mp4Btn');
  let canvas = null;
  try {
    canvas = frame.contentDocument && frame.contentDocument.querySelector('canvas');
  } catch {}
  if (!canvas || !canvas.captureStream || typeof MediaRecorder === 'undefined') {
    toast('Brauzeringiz video yozishni qo‘llab-quvvatlamaydi.');
    return;
  }
  const mimeCandidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
  ];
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
    toast(isMp4 ? 'MP4 video yuklab olindi!' : 'Video yuklab olindi (.webm — brauzer MP4 yozishni qo‘llamaydi).');
  };
  rec.start();
  setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, 6000);
};

function paint() {
  el('account').textContent = user ? '@' + user.name : 'Kirish';
  const adminBtn = document.getElementById('adminNav');
  if (adminBtn) adminBtn.hidden = !isAdmin();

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
  const modalSave = document.getElementById('modalSave');
  if (modalSave) {
    const on = window.isSceneSaved(current());
    modalSave.classList.toggle('on', on);
    modalSave.textContent = on ? '♥ Saqlangan' : '♡ Saqlash';
  }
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

let openPop = null;
function closePop() { if (openPop) { openPop.remove(); openPop = null; } }
document.addEventListener('click', e => {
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
    if (!user) { toast('Baholash uchun avval hisobingizga kiring.'); return showAuth(); }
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
document.addEventListener('mouseover', e => {
  const st = e.target.closest('#modalStars .st');
  if (!st) return;
  const v = Number(st.dataset.val);
  st.closest('#modalStars').querySelectorAll('.st').forEach(b => b.classList.toggle('hov', Number(b.dataset.val) <= v));
});
document.addEventListener('mouseout', e => {
  const bar = e.target.closest('#modalStars');
  if (bar && !bar.contains(e.relatedTarget)) bar.querySelectorAll('.st').forEach(b => b.classList.remove('hov'));
});

async function refresh() {
  const id = ++seq, r = await api('stats'); if (seq !== id) return;
  user = r.me || null;
  stats = Object.fromEntries((r.stats || []).map(s => [s.scene, s]));
  counts = Object.fromEntries((r.counts || []).map(s => [s.scene, s.n]));
  if (Array.isArray(r.ratings)) serverRatings = Object.fromEntries(r.ratings.map(x => [x.scene, x]));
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
  if (user) {
    const savedN = (allSaved[user.name.toLowerCase()] || []).length;
    el('activity').textContent = `${savedN} ta sahna saqlangan.`;
  }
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
window.requireAuth = showAuth;
window.isLoggedIn = () => !!user;
el('modalSave')?.addEventListener('click', () => window.toggleSaved(current()));
el('mp4Btn')?.addEventListener('click', () => window.downloadVideo());
el('commentLink').onclick = () => el('comments').scrollIntoView({ behavior: 'smooth' });
el('chatOpen').onclick = () => { el('chat').showModal(); chatFeed(true); };
window.updateThread(); refresh().catch(e => { el('account').title = e.message; });
setInterval(poll, 3000);
setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 15000);
