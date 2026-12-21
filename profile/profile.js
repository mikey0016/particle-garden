'use strict';
(() => {
  const G = window.Garden;
  const el = id => document.getElementById(id);
  let profile = null;
  let signup = false;
  let pendingAvatar; // undefined = unchanged, '' = remove, string = new data URL
  let orderImage = '';
  let blobUrls = [];
  let loadSeq = 0;
  let pendingRef = new URLSearchParams(location.search).get('ref') || '';
  try { if (pendingRef) sessionStorage.setItem('garden.ref', pendingRef); else pendingRef = sessionStorage.getItem('garden.ref') || ''; } catch {}

  const monthsUz = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
  function fmtDT(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${d.getDate()}-${monthsUz[d.getMonth()]}, ${d.getFullYear()} · ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  function fmtD(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${d.getDate()}-${monthsUz[d.getMonth()]}, ${d.getFullYear()}`;
  }
  function fmtWhen(ts) {
    try { return new Date(ts).toLocaleString('uz-UZ', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
    catch { return new Date(ts).toLocaleString(); }
  }
  function toast(msg) { G.toast(msg); }
  function esc(s) { return G.esc(s); }

  const STATUS = {
    pending: { label: 'Kutilmoqda', cls: 'gold', icon: '⏳' },
    processing: { label: 'Jarayonda', cls: 'blue', icon: '🎨' },
    ready: { label: 'Tayyor', cls: 'green', icon: '✓' },
    rejected: { label: 'Rad etildi', cls: 'red', icon: '✕' }
  };
  const METHOD_LABEL = { particles: 'Zarrachalar', classic: 'Ilk versiya', ascii: 'ASCII', '3d': '3D' };

  // ---------- tab navigation ----------
  const TABS = ['overview', 'stats', 'referral', 'orders', 'notifications', 'settings'];
  function setTab(tab, updateHash = true) {
    if (!TABS.includes(tab)) tab = 'overview';
    for (const t of TABS) {
      el('panel-' + t).hidden = t !== tab;
      const btn = document.querySelector(`.tab[data-tab="${t}"]`);
      if (btn) btn.classList.toggle('active', t === tab);
    }
    if (updateHash && location.hash.slice(1) !== tab) history.replaceState(null, '', location.pathname + location.search + '#' + tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function currentHashTab() { return location.hash.slice(1) || 'overview'; }
  el('tabs').addEventListener('click', e => {
    const b = e.target.closest('.tab[data-tab]');
    if (b) setTab(b.dataset.tab);
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-goto]');
    if (b) setTab(b.dataset.goto);
  });
  window.addEventListener('hashchange', () => { if (G.user) setTab(currentHashTab(), false); });

  // ---------- auth view ----------
  function showAuthView() {
    el('authView').hidden = false;
    el('appView').hidden = true;
    el('topUser').hidden = true;
    el('topLogout').hidden = true;
    el('topNotif').hidden = true;
    el('topActions').querySelector('a.btn').hidden = false;
    paintAuthForm();
  }
  function paintAuthForm() {
    el('authHeading').textContent = signup ? 'Ro‘yxatdan o‘tish' : 'Hisobingizga kiring';
    el('authSub').textContent = signup ? 'Yangi hisob yarating va referal imkoniyatlaridan foydalaning.' : 'Profil, referal havolasi va rasm buyurtmalari uchun tizimga kiring.';
    el('lgSubmit').textContent = signup ? 'Hisob yaratish' : 'Kirish';
    el('lgSwitch').textContent = signup ? 'Hisobim bor · Kirish' : 'Ro‘yxatdan o‘tish';
    el('lgRepeat').hidden = !signup;
    el('lgAgain').required = signup;
    el('lgPass').autocomplete = signup ? 'new-password' : 'current-password';
    if (signup && pendingRef) el('lgRef').value = pendingRef;
    el('lgErr').textContent = '';
  }
  el('lgSwitch').onclick = () => { signup = !signup; paintAuthForm(); };
  el('loginForm').onsubmit = async e => {
    e.preventDefault();
    const username = el('lgUser').value.trim(), pass = el('lgPass').value;
    if (signup && pass !== el('lgAgain').value) { el('lgErr').textContent = 'Parollar mos emas.'; return; }
    el('lgSubmit').disabled = true;
    try {
      const body = { username, pass };
      if (signup) {
        const ref = (el('lgRef').value || pendingRef || '').trim();
        if (ref) body.ref = ref;
      }
      const r = await G.api('POST', signup ? '/api/register' : '/api/login', body);
      el('loginForm').reset();
      pendingRef = '';
      try { sessionStorage.removeItem('garden.ref'); } catch {}
      G.setSession(r.token, r.state);
      toast(signup ? 'Hisob yaratildi. Xush kelibsiz!' : 'Xush kelibsiz, @' + r.user.username + '!');
      await loadProfile();
    } catch (err) { el('lgErr').textContent = err.message; }
    finally { el('lgSubmit').disabled = false; }
  };

  async function doLogout() {
    try { await G.api('POST', '/api/logout'); } catch {}
    G.clearSession();
    profile = null;
    showAuthView();
    toast('Hisobdan chiqdingiz.');
  }
  el('topLogout').onclick = doLogout;
  el('logoutBtn').onclick = doLogout;

  // ---------- data ----------
  function reloadProfile() { return loadProfile(); }
  function debouncedReload() { clearTimeout(debouncedReload._t); debouncedReload._t = setTimeout(() => { if (G.user) loadProfile(); }, 180); }

  async function loadProfile() {
    if (!G.token) { showAuthView(); return; }
    const seq = ++loadSeq;
    try {
      const data = await G.api('GET', '/api/profile');
      if (seq !== loadSeq) return;
      profile = data;
      renderAll();
    } catch (e) {
      if (e.status === 401) { showAuthView(); return; }
      toast(e.message);
    }
  }

  // ---------- rendering ----------
  function avatarHtml(user, sizeClass) {
    if (user.avatar) return `<img src="${esc(user.avatar)}" alt="Avatar">`;
    const ch = (user.display_name || user.username || '?').trim().charAt(0).toUpperCase() || '?';
    return esc(ch);
  }

  function renderAll() {
    if (!profile) return;
    el('authView').hidden = true;
    el('appView').hidden = false;
    renderTop();
    renderHero();
    renderOverview();
    renderStats();
    renderReferral();
    renderOrders();
    renderNotifications();
    renderSettings();
    setTab(currentHashTab(), false);
  }

  function renderTop() {
    const u = profile.user;
    el('topUser').hidden = false;
    el('topUser').textContent = '@' + u.username + (u.role === 'admin' ? ' · admin' : '');
    el('topLogout').hidden = false;
    el('topNotif').hidden = false;
    const n = profile.unread || 0;
    el('topUnread').textContent = n > 99 ? '99+' : String(n);
  }

  function renderHero() {
    const u = profile.user;
    el('heroAvatar').innerHTML = avatarHtml(u);
    el('heroName').textContent = u.display_name || u.username;
    el('heroHandle').textContent = '@' + u.username;
    el('heroMeta').innerHTML = [
      `<span class="tag">ID #${u.id}</span>`,
      `<span class="tag">📅 ${esc(fmtD(u.created_at))}</span>`,
      u.role === 'admin' ? '<span class="tag gold">★ Admin</span>' : '',
      `<span class="tag">🔗 ${profile.stats.referrals} referal</span>`
    ].join('');
  }

  function statCard(icon, value, label) {
    return `<div class="stat"><div class="ico">${icon}</div><b>${value}</b><span>${esc(label)}</span></div>`;
  }

  function renderOverview() {
    const s = profile.stats;
    el('overviewStats').innerHTML = [
      statCard('👥', s.referrals, 'Jami referallar'),
      statCard('✅', s.referralsSuccess, 'Muvaffaqiyatli referallar'),
      statCard('🖼', s.orders, 'Rasm buyurtmalari'),
      statCard('🎁', s.ordersReady, 'Tayyorlangan rasmlar')
    ].join('');
    const u = profile.user;
    el('infoList').innerHTML = `
      <div class="kv"><span>Ism</span><b>${esc(u.display_name || '—')}</b></div>
      <div class="kv"><span>Username</span><b>@${esc(u.username)}</b></div>
      <div class="kv"><span>User ID</span><b>#${u.id}</b></div>
      <div class="kv"><span>Ro‘yxatdan o‘tgan sana</span><b>${esc(fmtDT(u.created_at))}</b></div>
      <div class="kv"><span>Bio</span><b>${esc(u.bio || '—')}</b></div>`;
  }

  function renderStats() {
    const s = profile.stats;
    el('statsFull').innerHTML = [
      statCard('👥', s.referrals, 'Jami referallar'),
      statCard('✅', s.referralsSuccess, 'Muvaffaqiyatli referallar'),
      statCard('🖼', s.orders, 'Rasm buyurtmalari'),
      statCard('🎁', s.ordersReady, 'Tayyorlangan rasmlar'),
      statCard('⚡', s.creditsAvailable, 'Mavjud imkoniyatlar'),
      statCard('★', s.ratings, 'Berilgan baholar'),
      statCard('♥', s.saved, 'Saqlangan sahnalar'),
      statCard('💬', s.comments, 'Yozilgan izohlar'),
      statCard('✎', s.proposals, 'Nom takliflari')
    ].join('');
  }

  function renderReferral() {
    const u = profile.user;
    const link = new URL('../index.html?ref=' + encodeURIComponent(u.ref_code), location.href).href;
    el('refLink').value = link;
    el('refCode').textContent = u.ref_code;
    const s = profile.stats;
    el('refStats').innerHTML = [
      statCard('👥', s.referrals, 'Taklif qilingan do‘stlar'),
      statCard('⚡', s.creditsAvailable, 'Mavjud imkoniyatlar'),
      statCard('🎨', s.creditsUsed, 'Ishlatilgan imkoniyatlar')
    ].join('');
    el('refCount').textContent = profile.referrals.length + ' ta';
    el('refList').innerHTML = profile.referrals.length
      ? profile.referrals.map(r => {
          const st = r.order_status ? STATUS[r.order_status] : null;
          return `<div class="list-item">
            <div class="avatar" style="width:40px;height:40px;border-radius:13px;font-size:17px">${esc(r.username.charAt(0).toUpperCase())}</div>
            <div class="grow"><b>@${esc(r.username)}</b><small>Qo‘shildi: ${esc(fmtDT(r.created_at))}</small></div>
            ${st ? `<span class="tag ${st.cls}">${st.icon} ${st.label}</span>` : '<span class="tag">Imkoniyat ishlatilmagan</span>'}
          </div>`;
        }).join('')
      : '<p class="empty">Hali hech kim taklif qilinmagan. Havolani do‘stlaringizga yuboring.</p>';
  }

  // ---------- orders ----------
  function releaseBlobs() {
    for (const url of blobUrls) { try { URL.revokeObjectURL(url); } catch {} }
    blobUrls = [];
  }
  async function authedBlob(url) {
    const r = await fetch(G.apiUrl(url), { headers: { Authorization: 'Bearer ' + G.token } });
    if (!r.ok) throw new Error('Faylni yuklab bo‘lmadi.');
    const u = URL.createObjectURL(await r.blob());
    blobUrls.push(u);
    return u;
  }

  function renderOrders() {
    const s = profile.stats;
    el('creditCount').textContent = s.creditsAvailable;
    el('orderHint').textContent = s.creditsAvailable > 0
      ? `Sizda ${s.creditsAvailable} ta imkoniyat bor.`
      : 'Imkoniyat yo‘q — do‘stingizni referal havolangiz orqali taklif qiling.';
    el('orderSubmit').disabled = s.creditsAvailable <= 0;

    releaseBlobs();
    const list = el('ordersList');
    if (!profile.orders.length) {
      list.innerHTML = '<p class="empty">Hali buyurtmalar yo‘q.</p>';
      return;
    }
    list.innerHTML = profile.orders.map(o => {
      const st = STATUS[o.status] || { label: o.status, cls: '', icon: '•' };
      return `<div class="order" data-order="${o.id}">
        <div class="order-head">
          <div><b>${esc(o.title)}</b><div class="muted" style="font-size:12.5px">Usul: ${esc(METHOD_LABEL[o.method] || o.method)} · #${o.id} · ${esc(fmtDT(o.created_at))}</div></div>
          <span class="tag ${st.cls}">${st.icon} ${st.label}</span>
        </div>
        ${o.note ? `<p class="note">Izoh: ${esc(o.note)}</p>` : ''}
        ${o.status === 'processing' && o.due_at ? `<p class="note">⏱ 6 soatlik muddat: ${esc(fmtDT(o.due_at))} gacha</p>` : ''}
        ${o.status === 'ready' && o.ready_at ? `<p class="note">✓ Tayyor bo‘ldi: ${esc(fmtDT(o.ready_at))}</p>` : ''}
        ${o.admin_note ? `<p class="note">Admin javobi: ${esc(o.admin_note)}</p>` : ''}
        <div class="order-media">
          <div class="shot"><small>Siz yuborgan rasm</small><div class="loading" data-src="${esc(o.source_url)}">Yuklanmoqda…</div></div>
          ${o.has_result ? `<div class="shot"><small>Tayyor rasm</small><div class="loading" data-src="${esc(o.result_url)}" data-result="1">Yuklanmoqda…</div><button class="btn sm pri" type="button" data-download="${esc(o.result_url)}" data-filename="rasm-${o.id}.jpg" style="margin-top:10px">↓ Yuklab olish</button></div>` : ''}
        </div>
      </div>`;
    }).join('');

    // Lazily load private images with the auth header.
    list.querySelectorAll('.loading[data-src]').forEach(box => {
      authedBlob(box.dataset.src).then(url => {
        box.outerHTML = `<img src="${url}" alt="${box.dataset.result ? 'Tayyor rasm' : 'Yuborilgan rasm'}">`;
      }).catch(() => { box.textContent = 'Faylni yuklab bo‘lmadi.'; });
    });
  }

  el('ordersList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-download]');
    if (!btn) return;
    btn.disabled = true;
    try {
      const r = await fetch(G.apiUrl(btn.dataset.download), { headers: { Authorization: 'Bearer ' + G.token } });
      if (!r.ok) throw new Error('Faylni yuklab bo‘lmadi.');
      const blob = await r.blob();
      const type = blob.type || 'image/jpeg';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg';
      a.href = url;
      a.download = (btn.dataset.filename || 'rasm').replace(/\.jpg$/, '.' + ext);
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast('Rasm yuklab olindi!');
    } catch (err) { toast(err.message); }
    finally { btn.disabled = false; }
  });

  // Image resize helper (keeps uploads small and fast).
  function resizeImage(file, maxDim, square = false) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) return reject(new Error('Faqat JPG, PNG yoki WebP rasm tanlang.'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Faylni o‘qib bo‘lmadi.'));
      reader.onload = () => {
        const im = new Image();
        im.onerror = () => reject(new Error('Rasm ochilmadi.'));
        im.onload = () => {
          let w = im.width, h = im.height, sx = 0, sy = 0, sw = w, sh = h;
          if (square) {
            const side = Math.min(w, h);
            sx = Math.floor((w - side) / 2); sy = Math.floor((h - side) / 2); sw = sh = side;
            w = h = maxDim;
          } else if (Math.max(w, h) > maxDim) {
            const s = maxDim / Math.max(w, h);
            w = Math.round(w * s); h = Math.round(h * s);
          }
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          const x = c.getContext('2d');
          x.imageSmoothingQuality = 'high';
          x.drawImage(im, sx, sy, sw, sh, 0, 0, w, h);
          resolve(c.toDataURL('image/jpeg', 0.88));
        };
        im.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // Order image picker + drag/drop
  async function handleOrderFile(file) {
    try {
      const dataUrl = await resizeImage(file, 1400);
      orderImage = dataUrl;
      el('orderPreview').src = dataUrl;
      el('orderPreview').hidden = false;
      el('orderDropText').hidden = true;
      if (!el('orderTitle').value.trim()) el('orderTitle').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 60);
    } catch (err) { toast(err.message); }
  }
  el('orderFile').addEventListener('change', e => { if (e.target.files[0]) handleOrderFile(e.target.files[0]); });
  const drop = el('orderDrop');
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) handleOrderFile(e.dataTransfer.files[0]); });

  el('orderSubmit').onclick = async () => {
    if (profile.stats.creditsAvailable <= 0) { toast('Rasm buyurtma qilish imkoniyati yo‘q. Do‘stingizni taklif qiling.'); return; }
    const title = el('orderTitle').value.trim();
    const method = (document.querySelector('input[name="method"]:checked') || {}).value;
    if (!orderImage) { toast('Avval rasm tanlang.'); return; }
    if ([...title].length < 2) { toast('Buyurtma nomi kamida 2 belgi bo‘lsin.'); return; }
    const btn = el('orderSubmit');
    btn.disabled = true;
    try {
      await G.api('POST', '/api/orders', { title, note: el('orderNote').value.trim(), method, image: orderImage });
      toast('Buyurtma yuborildi! Admin tez orada qabul qiladi.');
      orderImage = '';
      el('orderPreview').hidden = true;
      el('orderPreview').removeAttribute('src');
      el('orderDropText').hidden = false;
      el('orderTitle').value = '';
      el('orderNote').value = '';
      el('orderFile').value = '';
      await loadProfile();
      setTab('orders');
    } catch (err) { toast(err.message); }
    finally { btn.disabled = false; }
  };

  // ---------- notifications ----------
  function renderNotifications() {
    const rows = profile.notifications || [];
    const n = profile.unread || 0;
    el('tabUnread').innerHTML = n > 0 ? `<span class="tag red" style="padding:1px 6px;font-size:10px">${n}</span>` : '';
    el('topUnread').textContent = n > 99 ? '99+' : String(n);
    el('topNotif').hidden = false;
    if (!rows.length) { el('notifList').innerHTML = '<p class="empty">Hali bildirishnomalar yo‘q.</p>'; return; }
    el('notifList').innerHTML = rows.map(n => `<button type="button" class="notif-item ${n.read_at ? '' : 'unread'}" data-nid="${n.id}" data-link="${esc(n.link || '')}">
      ${n.read_at ? '' : '<span class="dot"></span>'}
      <span class="grow"><b>${esc(n.title)}</b>${n.body ? `<span>${esc(n.body)}</span>` : ''}<time>${esc(fmtWhen(n.created_at))}</time></span>
    </button>`).join('');
  }
  el('topNotif').onclick = () => setTab('notifications');
  el('readAll').onclick = async () => {
    try { await G.api('POST', '/api/notifications/read', { all: true }); toast('Barchasi o‘qilgan deb belgilandi.'); await loadProfile(); }
    catch (e) { toast(e.message); }
  };
  el('notifList').addEventListener('click', async e => {
    const item = e.target.closest('.notif-item');
    if (!item) return;
    const nid = Number(item.dataset.nid);
    try { await G.api('POST', '/api/notifications/read', { id: nid }); } catch {}
    const link = item.dataset.link || '';
    const hash = link.includes('#') ? '#' + link.split('#')[1] : '';
    if (link.startsWith('/profile#')) { await loadProfile(); setTab(link.split('#')[1] || 'overview'); return; }
    if (link.startsWith('/profile')) { await loadProfile(); setTab('overview'); return; }
    if (link.startsWith('/index.html')) { location.href = '../index.html' + hash; return; }
    if (link.startsWith('/admin.html')) { location.href = '../admin.html' + hash; return; }
    await loadProfile();
  });

  // ---------- settings ----------
  function renderSettings() {
    const u = profile.user;
    el('setAvatar').innerHTML = avatarHtml(u);
    if (el('setName') !== document.activeElement) el('setName').value = u.display_name || '';
    if (el('setBio') !== document.activeElement) el('setBio').value = u.bio || '';
    el('adminLink').hidden = u.role !== 'admin';
  }
  el('avatarFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const dataUrl = await resizeImage(file, 256, true);
      pendingAvatar = dataUrl;
      el('setAvatar').innerHTML = `<img src="${dataUrl}" alt="Avatar">`;
      el('saveProfileMsg').textContent = 'Avatar tanlandi. Saqlash tugmasini bosing.';
    } catch (err) { toast(err.message); }
    el('avatarFile').value = '';
  });
  el('avatarRemove').onclick = () => {
    pendingAvatar = '';
    const u = profile.user;
    el('setAvatar').innerHTML = esc((u.display_name || u.username || '?').charAt(0).toUpperCase());
    el('saveProfileMsg').textContent = 'Avatar o‘chiriladi. Saqlash tugmasini bosing.';
  };
  el('saveProfile').onclick = async () => {
    const btn = el('saveProfile');
    btn.disabled = true;
    try {
      const body = { display_name: el('setName').value, bio: el('setBio').value };
      if (pendingAvatar !== undefined) body.avatar = pendingAvatar;
      const res = await G.api('POST', '/api/profile', body);
      pendingAvatar = undefined;
      if (G.state) G.state.me = { ...(G.state.me || {}), ...res.user };
      el('saveProfileMsg').textContent = 'Profil saqlandi ✓';
      toast('Profil saqlandi!');
      await loadProfile();
    } catch (err) { el('saveProfileMsg').textContent = err.message; toast(err.message); }
    finally { btn.disabled = false; }
  };
  el('changePass').onclick = async () => {
    const cur = el('curPass').value, np = el('newPass').value, np2 = el('newPass2').value;
    if (np.length < 8) { el('passMsg').textContent = 'Yangi parol kamida 8 belgi bo‘lsin.'; return; }
    if (np !== np2) { el('passMsg').textContent = 'Yangi parollar mos emas.'; return; }
    const btn = el('changePass');
    btn.disabled = true;
    try {
      await G.api('POST', '/api/profile', { currentPass: cur, newPass: np });
      el('curPass').value = ''; el('newPass').value = ''; el('newPass2').value = '';
      el('passMsg').textContent = 'Parol yangilandi ✓ Boshqa qurilmalardagi sessiyalar yopildi.';
      toast('Parol yangilandi!');
    } catch (err) { el('passMsg').textContent = err.message; }
    finally { btn.disabled = false; }
  };

  // ---------- copy referral link ----------
  el('copyRef').onclick = async () => {
    const link = el('refLink').value;
    try { await navigator.clipboard.writeText(link); toast('Referal havola nusxalandi!'); }
    catch { el('refLink').select(); document.execCommand && document.execCommand('copy'); toast('Havola tanlandi — nusxalab oling.'); }
  };

  // ---------- real-time ----------
  G.on('order', debouncedReload);
  G.on('notification', debouncedReload);
  G.on('role', debouncedReload);
  G.on('state', st => {
    if (!profile) return;
    // Refresh profile when a rename round tied/closed or admin changed data.
  });
  G.on('unread', () => { if (profile) { profile.unread = G.state.unread; renderTop(); renderNotifications(); } });

  // ---------- boot ----------
  G.init();
  if (G.token) loadProfile();
  else showAuthView();
})();
