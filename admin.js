'use strict';
(() => {
  const G = window.Garden;
  const $ = id => document.getElementById(id);
  let overview = null;
  let ovSeq = 0;
  let currentTab = 'scenes';
  let blobUrls = [];

  const monthsUz = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
  function fmtDT(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${d.getDate()}-${monthsUz[d.getMonth()]}, ${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  const esc = s => G.esc(s);
  const STATUS = {
    pending: { label: 'Kutilmoqda', cls: 'pending', icon: '⏳' },
    processing: { label: 'Jarayonda', cls: 'processing', icon: '🎨' },
    ready: { label: 'Tayyor', cls: 'ready', icon: '✓' },
    rejected: { label: 'Rad etildi', cls: 'rejected', icon: '✕' }
  };
  const METHOD_LABEL = { particles: 'Zarrachalar', classic: 'Ilk versiya', ascii: 'ASCII', '3d': '3D' };

  // ---------- auth gate ----------
  function showAdminUI(ok) {
    $('loginGate').hidden = ok;
    $('adminApp').hidden = !ok;
    $('adminTag').hidden = !ok;
    $('adminLogout').hidden = !ok;
    if (ok) { loadOverview(); }
  }

  async function checkAdminSession() {
    if (!G.token) return false;
    try {
      const st = await G.refreshState();
      return !!(st && st.me && st.me.role === 'admin');
    } catch { return false; }
  }

  $('adminLoginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = $('admErr');
    errEl.classList.remove('show');
    $('admSubmit').disabled = true;
    try {
      const r = await G.api('POST', '/api/login', { username: $('admUser').value.trim(), pass: $('admPass').value });
      if (!r.user || r.user.role !== 'admin') {
        try { await G.api('POST', '/api/logout'); } catch {}
        throw new Error('Bu hisobda admin ruxsati yo‘q.');
      }
      $('admPass').value = '';
      G.setSession(r.token, r.state);
      showAdminUI(true);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.add('show');
    } finally { $('admSubmit').disabled = false; }
  });

  $('adminLogout').addEventListener('click', async () => {
    try { await G.api('POST', '/api/logout'); } catch {}
    G.clearSession();
    overview = null;
    showAdminUI(false);
    G.toast('Admin sessiyasi yopildi.');
  });

  // ---------- tabs ----------
  $('adminTabs').addEventListener('click', e => {
    const b = e.target.closest('.tab[data-tab]');
    if (!b) return;
    setTab(b.dataset.tab);
  });
  function setTab(tab) {
    currentTab = tab;
    for (const b of $('adminTabs').querySelectorAll('.tab')) b.classList.toggle('active', b.dataset.tab === tab);
    for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'panel-' + tab;
    if (overview) renderTab();
  }

  // ---------- data ----------
  function debouncedLoad() {
    clearTimeout(debouncedLoad._t);
    debouncedLoad._t = setTimeout(() => { if (G.isAdmin()) loadOverview(); }, 180);
  }
  async function loadOverview() {
    const seq = ++ovSeq;
    try {
      const data = await G.api('GET', '/api/admin/overview');
      if (seq !== ovSeq) return;
      overview = data;
      renderAll();
    } catch (e) {
      if (e.status === 401 || e.status === 403) { showAdminUI(false); $('admErr').textContent = e.message; $('admErr').classList.add('show'); return; }
      G.toast(e.message);
    }
  }

  function releaseBlobs() {
    for (const u of blobUrls) { try { URL.revokeObjectURL(u); } catch {} }
    blobUrls = [];
  }
  async function authedBlob(url) {
    const blob = await G.fetchPrivate(url);
    const u = URL.createObjectURL(blob);
    blobUrls.push(u);
    return u;
  }
  function loadBlobImages(container) {
    container.querySelectorAll('.loading[data-src]').forEach(box => {
      authedBlob(box.dataset.src).then(url => {
        box.outerHTML = `<img src="${url}" alt="">`;
      }).catch(() => { box.textContent = 'Yuklab bo‘lmadi.'; });
    });
  }

  function namesMap() {
    const map = {};
    for (const n of (overview.names || [])) map[n.obj_key] = n.name;
    return map;
  }
  function objLabel(objKey) {
    if (objKey.startsWith('builtin:')) return '#' + objKey.slice(8);
    return 'Yangi sahna';
  }
  function sceneLabel(sceneKey, map) {
    const m = /^(?:particles|classic|ascii|3d)\/(\d+)$/.exec(sceneKey || '');
    if (m) return (map['builtin:' + m[1]] || ('#' + m[1])) + ' · ' + sceneKey.split('/')[0];
    const c = /^custom\/([a-z0-9]+)$/.exec(sceneKey || '');
    if (c) return (map['custom:' + c[1]] || 'Yangi sahna') + ' · custom';
    return sceneKey;
  }

  function renderAll() {
    const s = overview.stats;
    $('adminStats').innerHTML = [
      [s.users, 'Foydalanuvchilar'], [s.ratings, 'Baholar'], [s.comments, 'Izohlar'],
      [s.referrals, 'Referallar'], [s.proposals + ' / ' + s.votes, 'Taklif / ovoz'], [s.orders, 'Buyurtmalar']
    ].map(([v, l]) => `<div class="admin-stat"><b>${v}</b><span>${l}</span></div>`).join('');
    const pendingOrders = (s.ordersPending || 0) + (s.ordersProcessing || 0);
    $('badgeOrders').hidden = pendingOrders <= 0;
    $('badgeOrders').textContent = pendingOrders;
    const tied = s.tiedRounds || 0;
    $('badgeNames').hidden = tied <= 0;
    $('badgeNames').textContent = tied;
    fillNameSelect();
    renderTab();
  }

  function renderTab() {
    if (!overview) return;
    if (currentTab === 'scenes') renderCustomList();
    else if (currentTab === 'orders') renderOrders();
    else if (currentTab === 'names') renderNames();
    else if (currentTab === 'ratings') renderRatings();
    else if (currentTab === 'users') renderUsers();
    else if (currentTab === 'referrals') renderReferrals();
    else if (currentTab === 'notifications') renderNotificationsTab();
  }

  // ---------- scenes: upload + live preview ----------
  $('date').value = new Date().toISOString().slice(0, 10);
  function setStatus(msg, kind) {
    const el = $('status');
    el.textContent = msg;
    el.className = 'status show' + (kind ? ' ' + kind : '');
  }
  let currentImg = null, currentDataUrl = '', controller = null;

  function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

  function mountPreview() {
    if (!currentImg) return;
    if (controller) { controller.destroy(); controller = null; }
    $('previewEmpty').style.display = 'none';
    try {
      controller = GardenEngine.mountParticleScene($('preview'), currentImg, {
        hue: $('hue').value,
        gain: Number($('gain').value),
        edgeSoft: Number($('edgeSoft').value),
        seed: Math.abs(hashStr($('title').value || 'preview')) % 9999 + 100
      });
      $('publishBtn').disabled = false;
      $('downloadBtn').disabled = false;
      $('replayBtn').disabled = false;
    } catch (e) { setStatus('Xato: ' + e.message, 'err'); }
  }

  function handleFile(file) {
    if (!file || !file.type.startsWith('image/')) return setStatus('Faqat JPG, PNG yoki WebP rasm tanlang.', 'err');
    $('dropTitle').textContent = file.name;
    if (!$('title').value.trim()) {
      $('title').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).slice(0, 48);
    }
    const reader = new FileReader();
    reader.onload = () => {
      const rawImg = new Image();
      rawImg.onload = () => {
        const maxDim = 1400;
        let w = rawImg.width, h = rawImg.height;
        if (Math.max(w, h) > maxDim) {
          const s = maxDim / Math.max(w, h);
          w = Math.round(w * s); h = Math.round(h * s);
        }
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(rawImg, 0, 0, w, h);
        currentDataUrl = c.toDataURL('image/jpeg', 0.88);
        const im = new Image();
        im.onload = () => {
          currentImg = im;
          $('hue').value = GardenEngine.detectAccentHex(im);
          setStatus('Rasm zarrachalarga o‘tkazildi — kerak bo‘lsa rang/yorqinlikni sozlang.', 'ok');
          mountPreview();
        };
        im.src = currentDataUrl;
      };
      rawImg.src = reader.result;
    };
    reader.readAsDataURL(file);
  }
  $('drop').addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
  $('drop').addEventListener('dragleave', () => $('drop').classList.remove('over'));
  $('drop').addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); handleFile(e.dataTransfer.files[0]); });
  $('file').addEventListener('change', e => handleFile(e.target.files[0]));

  let debounce = 0;
  function schedulePreview() { clearTimeout(debounce); debounce = setTimeout(mountPreview, 180); }
  $('hue').addEventListener('input', schedulePreview);
  $('autoHue').addEventListener('click', () => { if (currentImg) { $('hue').value = GardenEngine.detectAccentHex(currentImg); mountPreview(); } });
  $('gain').addEventListener('input', () => { $('gainVal').textContent = Number($('gain').value).toFixed(2); schedulePreview(); });
  $('edgeSoft').addEventListener('input', () => { $('edgeVal').textContent = Number($('edgeSoft').value).toFixed(2); schedulePreview(); });
  $('replayBtn').addEventListener('click', () => controller && controller.replay());

  $('publishBtn').addEventListener('click', async () => {
    if (!currentImg || !controller) return;
    const name = $('title').value.trim() || 'Yangi sahna';
    const date = $('date').value || new Date().toISOString().slice(0, 10);
    $('publishBtn').disabled = true;
    setStatus('Yagona bazaga saqlanmoqda…', '');
    try {
      const thumb = controller.captureThumb();
      const res = await G.api('POST', '/api/admin/scenes', {
        name, date,
        hue: $('hue').value,
        gain: Number($('gain').value),
        edgeSoft: Number($('edgeSoft').value),
        seed: Math.abs(hashStr(name)) % 9999 + 100,
        image: currentDataUrl,
        thumb
      });
      setStatus('Tayyor! "' + res.name + '" saytga joylandi — endi u barcha foydalanuvchilarda darhol ko‘rinadi.', 'ok');
      G.toast('Sahna joylandi!');
      await loadOverview();
    } catch (e) {
      setStatus('Xato: ' + e.message, 'err');
    } finally {
      $('publishBtn').disabled = false;
    }
  });

  $('downloadBtn').addEventListener('click', async () => {
    if (!currentDataUrl) return;
    const engSrc = await fetch('engine.js?v=1').then(r => r.text());
    window.GardenEngineSource = engSrc;
    const html = GardenEngine.buildStandaloneHtml($('title').value.trim() || 'Zarralar sahna', currentDataUrl, {
      hue: $('hue').value, gain: $('gain').value, edgeSoft: $('edgeSoft').value, seed: 77
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = ($('title').value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'scene') + '.html';
    document.body.append(a); a.click(); a.remove();
  });

  function renderCustomList() {
    const items = overview.customScenes || [];
    $('customCount').textContent = items.length + ' ta';
    $('customList').innerHTML = items.length ? items.map(it => `
      <div class="item">
        <img src="${esc(G.apiUrl(it.thumb))}" alt="">
        <div class="meta">
          <b>${esc(it.name)}</b>
          <small>${esc(it.date || '')}</small>
          <div class="acts">
            <a href="index.html#custom/${encodeURIComponent(it.id)}" target="_blank" rel="noopener">Ko‘rish ↗</a>
            <button class="del" type="button" data-del-scene="${esc(it.id)}">O‘chirish</button>
          </div>
        </div>
      </div>
    `).join('') : '<p class="muted" style="grid-column:1/-1">Hali yangi rasm joylanmagan.</p>';
  }
  $('customList').addEventListener('click', async e => {
    const b = e.target.closest('[data-del-scene]');
    if (!b) return;
    if (!confirm('Bu sahna barcha foydalanuvchilardan o‘chiriladi. Davom eting?')) return;
    try {
      await G.api('DELETE', '/api/admin/scenes/' + encodeURIComponent(b.dataset.delScene));
      G.toast('Sahna o‘chirildi.');
      await loadOverview();
    } catch (err) { G.toast(err.message); }
  });

  // ---------- orders ----------
  function renderOrders() {
    releaseBlobs();
    const orders = overview.orders || [];
    const s = overview.stats;
    $('ordersSummary').textContent = `Kutilmoqda: ${s.ordersPending} · Jarayonda: ${s.ordersProcessing} · Tayyor: ${s.ordersReady} · Rad etilgan: ${s.ordersRejected}`;
    const list = $('ordersList');
    if (!orders.length) { list.innerHTML = '<p class="muted">Hali buyurtmalar yo‘q.</p>'; return; }
    list.innerHTML = orders.map(o => {
      const st = STATUS[o.status] || { label: o.status, cls: '', icon: '•' };
      let actions = '';
      if (o.status === 'pending') {
        actions = `<button class="btn pri sm" type="button" data-order-action="processing" data-id="${o.id}">✓ Qabul qilish</button>
          <button class="btn danger sm" type="button" data-order-action="rejected" data-id="${o.id}">✕ Rad etish</button>`;
      } else if (o.status === 'processing') {
        actions = `<input type="file" accept="image/jpeg,image/png,image/webp" hidden data-result-file="${o.id}">
          <button class="btn pri sm" type="button" data-pick-result="${o.id}">🖼 Tayyor rasmni yuklash</button>
          <button class="btn danger sm" type="button" data-order-action="rejected" data-id="${o.id}">✕ Rad etish</button>`;
      }
      return `<div class="rowitem" data-order="${o.id}">
        <div class="top">
          <div><b>#${o.id} · ${esc(o.title)}</b> <small>@${esc(o.username)}</small></div>
          <span class="tag ${st.cls}">${st.icon} ${st.label}</span>
        </div>
        <div class="meta">Usul: <b>${esc(METHOD_LABEL[o.method] || o.method)}</b> · Yuborilgan: ${esc(fmtDT(o.created_at))}${o.due_at ? ' · Muddat: ' + esc(fmtDT(o.due_at)) : ''}${o.ready_at ? ' · Tayyor: ' + esc(fmtDT(o.ready_at)) : ''}</div>
        ${o.note ? `<div class="meta">Mijoz izohi: ${esc(o.note)}</div>` : ''}
        ${o.admin_note ? `<div class="meta">Admin izohi: ${esc(o.admin_note)}</div>` : ''}
        <div class="order-media">
          <div class="shot"><small>Yuborilgan rasm</small><div class="loading" data-src="${esc(o.source_url)}">Yuklanmoqda…</div></div>
          ${o.result_url ? `<div class="shot"><small>Tayyor rasm</small><div class="loading" data-src="${esc(o.result_url)}">Yuklanmoqda…</div></div>` : ''}
        </div>
        ${actions ? `<div class="acts">${actions}</div>` : ''}
      </div>`;
    }).join('');
    loadBlobImages(list);
  }

  $('ordersList').addEventListener('click', async e => {
    const pick = e.target.closest('[data-pick-result]');
    if (pick) {
      const input = $('ordersList').querySelector(`input[data-result-file="${pick.dataset.pickResult}"]`);
      if (input) input.click();
      return;
    }
    const btn = e.target.closest('[data-order-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const action = btn.dataset.orderAction;
    const body = { action };
    if (action === 'rejected') {
      const note = prompt('Rad etish sababi (mijozga ko‘rinadi):', '');
      if (note === null) return;
      body.note = note;
    }
    btn.disabled = true;
    try {
      await G.api('POST', '/api/admin/orders/' + id, body);
      G.toast(action === 'processing' ? 'Buyurtma qabul qilindi. Mijozga xabar yuborildi.' : 'Buyurtma rad etildi.');
      await loadOverview();
    } catch (err) { G.toast(err.message); btn.disabled = false; }
  });

  $('ordersList').addEventListener('change', async e => {
    const input = e.target.closest('input[data-result-file]');
    if (!input || !input.files[0]) return;
    const id = input.dataset.resultFile;
    const file = input.files[0];
    try {
      if (!file.type.startsWith('image/')) throw new Error('Faqat rasm faylini yuklang.');
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Faylni o‘qib bo‘lmadi.'));
        reader.onload = () => {
          const im = new Image();
          im.onerror = () => reject(new Error('Rasm ochilmadi.'));
          im.onload = () => {
            const maxDim = 1400;
            let w = im.width, h = im.height;
            if (Math.max(w, h) > maxDim) { const s = maxDim / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
            const c = document.createElement('canvas'); c.width = w; c.height = h;
            c.getContext('2d').drawImage(im, 0, 0, w, h);
            resolve(c.toDataURL('image/jpeg', 0.88));
          };
          im.src = reader.result;
        };
        reader.readAsDataURL(file);
      });
      G.toast('Tayyor rasm yuklanmoqda…');
      await G.api('POST', '/api/admin/orders/' + id, { action: 'ready', image: dataUrl });
      G.toast('Buyurtma tayyor deb belgilandi. Mijozga xabar yuborildi.');
      await loadOverview();
    } catch (err) { G.toast(err.message); }
    input.value = '';
  });

  // ---------- names & voting ----------
  function fillNameSelect() {
    const sel = $('nameObj');
    if (!sel) return;
    const prev = sel.value;
    const map = namesMap();
    const keys = Object.keys(map).sort((a, b) => {
      const ab = a.startsWith('builtin:'), bb = b.startsWith('builtin:');
      if (ab !== bb) return ab ? -1 : 1;
      if (ab) return Number(a.slice(8)) - Number(b.slice(8));
      return a.localeCompare(b);
    });
    sel.innerHTML = keys.map(k => `<option value="${esc(k)}">${esc(objLabel(k))} — ${esc(map[k])}</option>`).join('');
    if (prev && keys.includes(prev)) sel.value = prev;
  }

  function renderNames() {
    releaseBlobs();
    const map = namesMap();
    const rounds = overview.rounds || [];
    $('roundsList').innerHTML = rounds.length ? rounds.map(r => {
      const st = r.status === 'open' ? { label: 'Ovoz berish ochiq', cls: 'open' } : r.status === 'tied' ? { label: 'Ovozlar teng', cls: 'tied' } : { label: 'Yakunlangan', cls: 'closed' };
      const curName = map[r.obj_key] || '—';
      const proposals = r.proposals || [];
      const histogram = new Map(proposals.map(p => [p.name, p.votes]));
      const maxVotes = proposals.reduce((m, p) => Math.max(m, p.votes), 0);
      return `<div class="rowitem">
        <div class="top">
          <div><b>${esc(objLabel(r.obj_key))} — ${esc(curName)}</b> <small>Round #${r.id}</small></div>
          <span class="tag ${st.cls}">${st.label}</span>
        </div>
        <div class="meta">Boshlandi: ${esc(fmtDT(r.started_at))} · Tugaydi: ${esc(fmtDT(r.ends_at))}${r.status === 'closed' ? ' · Yopildi: ' + esc(fmtDT(r.closed_at)) : ''}</div>
        ${proposals.map(p => `<div class="proposal-row">
          <span><b>${esc(p.name)}</b> <small style="color:#9d92a5">@${esc(p.username)}</small></span>
          <span class="votes">${p.votes} ovoz</span>
          ${r.status === 'tied' ? `<button class="btn pri sm" type="button" data-resolve-round="${r.id}" data-proposal="${p.id}">🏆 G‘olib qilish</button>` : ''}
          ${r.status === 'closed' && r.winner_proposal_id === p.id ? '<span class="tag ready">🏆 G‘olib</span>' : ''}
          ${r.status === 'tied' && p.votes === maxVotes ? '<span class="tag tied">Teng</span>' : ''}
        </div>`).join('')}
      </div>`;
    }).join('') : '<p class="muted">Hozircha ovoz berish jarayonlari yo‘q.</p>';

    const hist = overview.history || [];
    $('nameHistory').innerHTML = hist.length ? hist.map(h => `<div class="rowitem">
      <b>${esc(objLabel(h.obj_key))}: ${esc(h.old_name || '—')} → ${esc(h.new_name)}</b>
      <div class="meta">${esc(fmtDT(h.created_at))}${h.decided_by_name ? ' · admin @' + esc(h.decided_by_name) : ' · avtomatik ovoz bilan'}${h.proposal_id ? ' · taklif #' + h.proposal_id : ''}</div>
    </div>`).join('') : '<p class="muted">Hali nom o‘zgartirilmagan.</p>';

    const keys = Object.keys(map).sort((a, b) => {
      const ab = a.startsWith('builtin:'), bb = b.startsWith('builtin:');
      if (ab !== bb) return ab ? -1 : 1;
      if (ab) return Number(a.slice(8)) - Number(b.slice(8));
      return a.localeCompare(b);
    });
    $('allNames').innerHTML = keys.map(k => `<span class="name-chip"><b>${esc(objLabel(k))}</b> ${esc(map[k])}</span>`).join('');
  }

  $('setNameBtn').addEventListener('click', async () => {
    const objKey = $('nameObj').value;
    const name = $('nameNew').value.trim();
    const msg = $('setNameMsg');
    if ([...name].length < 2) { msg.textContent = 'Nom kamida 2 belgi bo‘lsin.'; msg.className = 'status show err'; return; }
    try {
      const btn = $('setNameBtn');
      btn.disabled = true;
      await G.api('POST', '/api/admin/names/set', { objKey, name });
      $('nameNew').value = '';
      msg.textContent = 'Nom o‘rnatildi va barcha foydalanuvchilarga yuborildi.';
      msg.className = 'status show ok';
      G.toast('Nom yangilandi.');
      await loadOverview();
    } catch (e) { msg.textContent = e.message; msg.className = 'status show err'; }
    finally { $('setNameBtn').disabled = false; }
  });

  $('roundsList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-resolve-round]');
    if (!btn) return;
    if (!confirm('Bu taklifni g‘olib sifatida tasdiqlaysizmi?')) return;
    btn.disabled = true;
    try {
      await G.api('POST', '/api/admin/rounds/' + btn.dataset.resolveRound + '/resolve', { proposalId: Number(btn.dataset.proposal) });
      G.toast('G‘olib nom o‘rnatildi.');
      await loadOverview();
    } catch (err) { G.toast(err.message); btn.disabled = false; }
  });

  // ---------- ratings ----------
  function renderRatings() {
    const map = namesMap();
    const ratings = overview.ratings || [];
    $('ratingsSummary').innerHTML = ratings.length ? ratings.map(r => `<div class="rowitem">
      <div class="top"><b>${esc(sceneLabel(r.scene, map))}</b><span class="tag">★ ${Number(r.avg).toFixed(2)} · ${r.count} ovoz</span></div>
      <div class="meta">5★: ${r.s5} · 4★: ${r.s4} · 3★: ${r.s3} · 2★: ${r.s2} · 1★: ${r.s1} &nbsp; <small>(${esc(r.scene)})</small></div>
    </div>`).join('') : '<p class="muted">Hali baholar yo‘q.</p>';
    const rows = overview.ratingRows || [];
    $('ratingRows').innerHTML = rows.length ? rows.map(r => `<div class="rowitem">
      <div class="top">
        <span><b>@${esc(r.username)}</b> → ${esc(sceneLabel(r.scene, map))} · <b style="color:#ffca58">★ ${r.stars}</b></span>
        <button class="btn danger sm" type="button" data-del-rating="${esc(r.user_id)}" data-scene="${esc(r.scene)}">O‘chirish</button>
      </div>
      <div class="meta">${esc(fmtDT(r.updated_at))}</div>
    </div>`).join('') : '<p class="muted">Hali baholar yo‘q.</p>';
  }
  $('ratingRows').addEventListener('click', async e => {
    const btn = e.target.closest('[data-del-rating]');
    if (!btn) return;
    if (!confirm('Bu bahoni o‘chirasizmi?')) return;
    btn.disabled = true;
    try {
      await G.api('POST', '/api/admin/ratings/delete', { userId: Number(btn.dataset.delRating), scene: btn.dataset.scene });
      G.toast('Baho o‘chirildi. Reyting hamma uchun yangilandi.');
      await loadOverview();
    } catch (err) { G.toast(err.message); btn.disabled = false; }
  });

  // ---------- users ----------
  function renderUsers() {
    const me = G.user;
    const users = overview.users || [];
    $('usersList').innerHTML = users.map(u => `<div class="rowitem">
      <div class="top">
        <span><b>@${esc(u.username)}</b> <small>#${u.id} · ${esc(fmtDT(u.created_at))}</small></span>
        <span class="tag ${u.role === 'admin' ? 'admin' : ''}">${u.role === 'admin' ? '★ Admin' : 'Foydalanuvchi'}</span>
      </div>
      <div class="meta">Referallar: ${u.referrals} · Buyurtmalar: ${u.orders} · Baholar: ${u.ratings} · Izohlar: ${u.comments}${u.display_name ? ' · Ism: ' + esc(u.display_name) : ''}</div>
      <div class="acts">
        ${me && me.id === u.id ? '<span class="muted" style="margin:0">Bu sizning hisobingiz</span>' :
          `<button class="btn sm" type="button" data-role-user="${u.id}" data-role="${u.role === 'admin' ? 'user' : 'admin'}">${u.role === 'admin' ? 'Admin huquqini olish' : 'Admin qilish'}</button>`}
      </div>
    </div>`).join('');
  }
  $('usersList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-role-user]');
    if (!btn) return;
    if (!confirm(btn.dataset.role === 'admin' ? 'Bu foydalanuvchiga admin huquqi berilsinmi?' : 'Admin huquqi olinsinmi?')) return;
    btn.disabled = true;
    try {
      await G.api('POST', '/api/admin/users/' + btn.dataset.roleUser + '/role', { role: btn.dataset.role });
      G.toast('Rol o‘zgartirildi.');
      await loadOverview();
    } catch (err) { G.toast(err.message); btn.disabled = false; }
  });

  // ---------- referrals ----------
  function renderReferrals() {
    const refs = overview.referrals || [];
    $('referralsList').innerHTML = refs.length ? refs.map(r => `<div class="rowitem">
      <div class="top">
        <span><b>@${esc(r.referrer)}</b> → <b>@${esc(r.referred)}</b></span>
        ${r.order_status ? `<span class="tag ${(STATUS[r.order_status] || {}).cls || ''}">${(STATUS[r.order_status] || {}).label || r.order_status}${r.order_id ? ' #' + r.order_id : ''}</span>` : '<span class="tag">Imkoniyat ishlatilmagan</span>'}
      </div>
      <div class="meta">${esc(fmtDT(r.created_at))} · Referal #${r.id}</div>
    </div>`).join('') : '<p class="muted">Hali referallar yo‘q.</p>';
  }

  // ---------- notifications & audit ----------
  function renderNotificationsTab() {
    const notifs = overview.notifications || [];
    $('adminNotifs').innerHTML = notifs.length ? notifs.map(n => `<div class="rowitem">
      <div class="top"><b>@${esc(n.username)} · ${esc(n.title)}</b><span class="tag">${esc(n.type)}</span></div>
      ${n.body ? `<div class="meta">${esc(n.body)}</div>` : ''}
      <div class="meta">${esc(fmtDT(n.created_at))}${n.read_at ? ' · o‘qilgan' : ' · o‘qilmagan'}</div>
    </div>`).join('') : '<p class="muted">Hali bildirishnomalar yo‘q.</p>';
    const audit = overview.audit || [];
    $('auditList').innerHTML = audit.length ? audit.map(a => `<div class="rowitem">
      <div class="top"><b>${esc(a.action)}</b><small>${esc(fmtDT(a.created_at))}${a.actor ? ' · @' + esc(a.actor) : ''}</small></div>
      <div class="meta">${esc(a.target)}${a.details ? ' · ' + esc(a.details) : ''}</div>
    </div>`).join('') : '<p class="muted">Audit jurnali bo‘sh.</p>';
  }

  $('bcSend').addEventListener('click', async () => {
    const msg = $('bcMsg');
    const title = $('bcTitle').value.trim();
    if (title.length < 2) { msg.textContent = 'Sarlavha kamida 2 belgi bo‘lsin.'; msg.className = 'status show err'; return; }
    $('bcSend').disabled = true;
    try {
      const res = await G.api('POST', '/api/admin/notify', { title, body: $('bcBody').value, link: $('bcLink').value });
      $('bcTitle').value = ''; $('bcBody').value = ''; $('bcLink').value = '';
      msg.textContent = `Xabar ${res.sent} ta foydalanuvchiga yuborildi.`;
      msg.className = 'status show ok';
      G.toast('Umumiy xabar yuborildi.');
      await loadOverview();
    } catch (e) { msg.textContent = e.message; msg.className = 'status show err'; }
    finally { $('bcSend').disabled = false; }
  });

  $('backupBtn').addEventListener('click', async () => {
    const btn = $('backupBtn');
    btn.disabled = true;
    try {
      let blob, filename;
      if (G.isSupabase) {
        const data = await G.api('GET', '/api/admin/backup');
        blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        filename = 'garden-backup-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
      } else {
        const r = await fetch(G.apiUrl('/api/admin/backup'), { headers: { Authorization: 'Bearer ' + G.token } });
        if (!r.ok) throw new Error('Zaxira nusxasini olishning imkoni bo‘lmadi.');
        blob = await r.blob();
        filename = 'garden-backup-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.db';
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      G.toast('Baza zaxira nusxasi yuklab olindi.');
    } catch (e) { G.toast(e.message); }
    finally { btn.disabled = false; }
  });

  // ---------- real-time ----------
  G.on('admin', debouncedLoad);
  G.on('state', debouncedLoad);

  // ---------- boot ----------
  G.init();
  checkAdminSession().then(showAdminUI);
})();
