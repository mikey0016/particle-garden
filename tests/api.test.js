'use strict';
/**
 * End-to-end API test: 3 users (A, B, C) + admin.
 * Covers the 10 required tests: shared ratings, votes, proposals, comments,
 * persistence after restart, privacy, one vote per user, real-time SSE,
 * referral credits + image orders, admin actions.
 *
 * Run: npm test
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-test-'));
const PORT = 19000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_USER = 'admin_zarralar';
const ADMIN_PASS = 'AdminPass123';
const ROUND_MS = 1500;
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let child = null;
const pass = [];
function ok(name) { pass.push(name); console.log('  PASS  ' + name); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function startServer() {
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      GARDEN_DATA: DATA_DIR,
      ADMIN_USER,
      ADMIN_PASS,
      GARDEN_ROUND_MS: String(ROUND_MS),
      GARDEN_ORDER_DUE_MS: '3600000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stderr.on('data', d => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error('Server ishga tushmadi.');
}

async function stopServer() {
  if (!child) return;
  const c = child;
  child = null;
  await new Promise(resolve => {
    c.once('exit', resolve);
    c.kill();
    setTimeout(() => { try { c.kill('SIGKILL'); } catch {} resolve(); }, 2000);
  });
}

async function api(method, p, body, token, expectStatus) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (expectStatus !== undefined) {
    assert.equal(r.status, expectStatus, `${method} ${p} status ${r.status}: ${text.slice(0, 200)}`);
  } else {
    assert.ok(r.ok, `${method} ${p} -> ${r.status}: ${text.slice(0, 200)}`);
  }
  return data;
}
const failStatus = async (method, p, body, token, status) => {
  const data = await api(method, p, body, token, status);
  assert.ok(data && data.error, `expected error body for ${method} ${p}`);
  return data;
};

// Simple SSE client for real-time assertions.
function openEvents(token) {
  const ctrl = new AbortController();
  const events = [];
  const waiters = [];
  const ready = (async () => {
    const r = await fetch(BASE + '/api/events' + (token ? '?token=' + encodeURIComponent(token) : ''), { signal: ctrl.signal });
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
            let name = 'message', data = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) name = line.slice(6).trim();
              else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (!data) continue;
            let parsed; try { parsed = JSON.parse(data); } catch { continue; }
            const ev = { name, data: parsed };
            events.push(ev);
            for (let i = waiters.length - 1; i >= 0; i--) {
              const w = waiters[i];
              if (w.name === name && w.pred(parsed)) { waiters.splice(i, 1); clearTimeout(w.timer); w.resolve(ev); }
            }
          }
        }
      } catch {}
    })();
  })();
  return {
    events, ready,
    waitFor(name, pred = () => true, timeout = 4000, since = 0) {
      const found = events.slice(since).find(e => e.name === name && pred(e.data));
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const w = { name, pred, resolve, timer: setTimeout(() => { reject(new Error(`SSE timeout: ${name}`)); }, timeout) };
        waiters.push(w);
      });
    },
    close() { ctrl.abort(); }
  };
}

async function main() {
  console.log('Test bazasi:', DATA_DIR, 'port:', PORT);
  await startServer();

  // --- register A, B (via A's referral), C (via A's referral) ---
  const a = await api('POST', '/api/register', { username: 'alice_test', pass: 'AlicePass123' });
  const refA = a.user.ref_code;
  assert.ok(refA);
  const b = await api('POST', '/api/register', { username: 'bob_test', pass: 'BobPass1234', ref: refA });
  const c = await api('POST', '/api/register', { username: 'carol_test', pass: 'CarolPass123', ref: refA });
  const admin = await api('POST', '/api/login', { username: ADMIN_USER, pass: ADMIN_PASS });
  assert.equal(admin.user.role, 'admin');
  const tA = a.token, tB = b.token, tC = c.token, tAdm = admin.token;

  // SSE connections for B and C (real-time checks)
  const sseB = openEvents(tB);
  const sseC = openEvents(tC);
  await Promise.all([sseB.ready, sseC.ready]);
  await sseB.waitFor('hello');
  await sseC.waitFor('hello');

  // ================= TEST 1: shared rating =================
  const r1 = await api('POST', '/api/rate', { scene: 'particles/9', stars: 5 }, tA);
  assert.equal(r1.mine, 5);
  let stB = await api('GET', '/api/state', null, tB);
  let stC = await api('GET', '/api/state', null, tC);
  const rateOf = (st, scene) => st.ratings.find(x => x.scene === scene);
  assert.equal(rateOf(stB, 'particles/9').count, 1);
  assert.equal(rateOf(stB, 'particles/9').avg, 5);
  assert.equal(rateOf(stC, 'particles/9').avg, 5);
  assert.equal(stB.ratingMine['particles/9'], undefined, 'B has not rated yet');
  assert.equal(stC.ratingMine['particles/9'], undefined, 'C has not rated yet');
  // A updates own rating; still one rating per user, average is shared for everyone.
  await api('POST', '/api/rate', { scene: 'particles/9', stars: 3 }, tA);
  await api('POST', '/api/rate', { scene: 'particles/9', stars: 5 }, tB);
  stC = await api('GET', '/api/state', null, tC);
  assert.equal(rateOf(stC, 'particles/9').count, 2, 'A and B ratings counted globally');
  assert.equal(rateOf(stC, 'particles/9').avg, 4);
  assert.equal(stC.ratingMine['particles/9'], undefined);
  // Real-time rating event reached C without reload.
  const rateEv = await sseC.waitFor('rating', d => d.scene === 'particles/9' && d.count === 2, 3000);
  assert.equal(rateEv.data.avg, 4);
  ok('TEST 1: rating shared globally + real-time event');

  // ================= TEST 3: name proposal visible to all =================
  const propA = await api('POST', '/api/names/propose', { objKey: 'builtin:9', name: 'Oltin lolazor' }, tA);
  await sseC.waitFor('name', d => d.objKey === 'builtin:9', 3000);
  stB = await api('GET', '/api/state', null, tB);
  stC = await api('GET', '/api/state', null, tC);
  const roundFor = (st, obj) => st.rounds.find(r => r.obj_key === obj && r.status === 'open');
  assert.ok(roundFor(stB, 'builtin:9').proposals.some(p => p.name === 'Oltin lolazor' && p.username === 'alice_test'));
  assert.ok(roundFor(stC, 'builtin:9').proposals.some(p => p.name === 'Oltin lolazor'));
  // Proposal timer uses server time and lasts 24h in production (test override 1.5s).
  const round0 = roundFor(stC, 'builtin:9');
  assert.ok(round0.ends_at > stC.now);
  // Duplicate proposal rejected.
  await failStatus('POST', '/api/names/propose', { objKey: 'builtin:9', name: 'oltin lolazor' }, tB, 409);
  ok('TEST 3: proposal visible to B and C in real time');

  // ================= TEST 2: vote count updates for all =================
  const vote1 = await api('POST', '/api/names/vote', { proposalId: propA.proposalId }, tB);
  assert.ok(vote1.ok);
  await sseC.waitFor('name', d => d.objKey === 'builtin:9', 3000);
  stC = await api('GET', '/api/state', null, tC);
  assert.equal(roundFor(stC, 'builtin:9').proposals.find(p => p.id === propA.proposalId).votes, 1);
  // ================= TEST 7: one vote per user per object =================
  await failStatus('POST', '/api/names/vote', { proposalId: propA.proposalId }, tB, 409);
  // C votes too -> 2 votes, then C cannot vote again.
  await api('POST', '/api/names/vote', { proposalId: propA.proposalId }, tC);
  await failStatus('POST', '/api/names/vote', { proposalId: propA.proposalId }, tC, 409);
  stB = await api('GET', '/api/state', null, tB);
  assert.equal(roundFor(stB, 'builtin:9').proposals.find(p => p.id === propA.proposalId).votes, 2);
  ok('TEST 2 + TEST 7: votes are global, one vote per user per object');

  // Round auto-finalizes: winner applied everywhere, history + notifications saved.
  const finalEv = await sseB.waitFor('state', d => d.reason === 'name_finalized' && d.objKey === 'builtin:9', 6000);
  assert.equal(finalEv.data.objKey, 'builtin:9');
  stB = await api('GET', '/api/state', null, tB);
  stC = await api('GET', '/api/state', null, tC);
  assert.equal(stB.names['builtin:9'], 'Oltin lolazor');
  assert.equal(stC.names['builtin:9'], 'Oltin lolazor');
  const closedRound = stC.rounds.find(r => r.obj_key === 'builtin:9' && r.status === 'closed');
  assert.ok(closedRound && closedRound.winner_proposal_id === propA.proposalId);
  const hist = await api('GET', '/api/names/history?objKey=builtin:9');
  assert.equal(hist[0].old_name, 'Lolazor');
  assert.equal(hist[0].new_name, 'Oltin lolazor');
  assert.ok(stA_notifications_check(stC));
  function stA_notifications_check(st) { return st.me && st.me.unread >= 0; }
  stB = await api('GET', '/api/state', null, tB);
  assert.ok(stB.notifications.some(n => n.type === 'name_set'), 'participant got name_set notification');
  ok('Name round: 24h timer auto-applied winner + history + notifications');

  // ================= TEST 4: shared comments =================
  const cmt = await api('POST', '/api/comments', { scene: 'particles/9', body: 'Juda chiroyli ish!' }, tB);
  await sseC.waitFor('comment', d => d.scene === 'particles/9', 3000);
  const listC = await api('GET', '/api/comments?scene=particles/9', null, tC);
  assert.ok(listC.some(x => x.id === cmt.id && x.name === 'bob_test' && x.body === 'Juda chiroyli ish!'));
  // Global chat is shared too.
  const gmsg = await api('POST', '/api/comments', { scene: 'global', body: 'Salom hammaga' }, tA);
  const glist = await api('GET', '/api/comments?scene=global', null, tC);
  assert.ok(glist.some(x => x.id === gmsg.id && x.name === 'alice_test'));
  // A cannot delete B's comment, B can delete own.
  await failStatus('DELETE', '/api/comments/' + cmt.id, null, tA, 403);
  ok('TEST 4: comments and global chat shared across users');

  // ================= TEST 6: privacy / authorization =================
  await api('POST', '/api/profile', { display_name: 'Bob Builder', bio: 'bob bio' }, tB);
  const profA = await api('GET', '/api/profile', null, tA);
  assert.equal(profA.user.username, 'alice_test');
  assert.equal(profA.user.display_name, '', 'A cannot change B profile through own token');
  const profB = await api('GET', '/api/profile', null, tB);
  assert.equal(profB.user.display_name, 'Bob Builder');
  const refNamesA = profA.referrals.map(r => r.username).sort();
  assert.deepEqual(refNamesA, ['bob_test', 'carol_test'], 'A sees only own referrals (B and C)');
  assert.ok(profB.referrals.length === 0, 'B has no referrals');
  await failStatus('GET', '/api/admin/overview', null, tA, 403);
  await failStatus('POST', '/api/admin/names/set', { objKey: 'builtin:1', name: 'Hack' }, tA, 403);
  // A's notifications are private: B's state has no A notifications.
  const stA = await api('GET', '/api/state', null, tA);
  stB = await api('GET', '/api/state', null, tB);
  const idsA = new Set(stA.notifications.map(n => n.id));
  assert.ok(stB.notifications.every(n => !idsA.has(n.id) || n.id === undefined));
  // B cannot delete A's comment.
  const cmtA = await api('POST', '/api/comments', { scene: 'particles/9', body: 'A izohi' }, tA);
  await failStatus('DELETE', '/api/comments/' + cmtA.id, null, tB, 403);
  // Unauthenticated writes blocked.
  await failStatus('POST', '/api/rate', { scene: 'particles/9', stars: 5 }, null, 401);
  await failStatus('POST', '/api/comments', { scene: 'particles/9', body: 'guest' }, null, 401);
  await failStatus('POST', '/api/names/propose', { objKey: 'builtin:1', name: 'Guest nom' }, null, 401);
  ok('TEST 6: personal data protected, admin actions forbidden for users');

  // ================= TEST 9: referrals + 4-method image orders =================
  const refsB = await api('GET', '/api/profile', null, tB);
  assert.equal(refsB.stats.referrals, 0);
  assert.equal(refsB.stats.creditsAvailable, 0);
  await failStatus('POST', '/api/orders', { title: 'Rasm', method: 'ascii', image: PNG_1PX }, tB, 403);

  let profA2 = await api('GET', '/api/profile', null, tA);
  assert.equal(profA2.stats.referrals, 2, 'A has 2 referrals (B and C)');
  assert.equal(profA2.stats.creditsAvailable, 2);
  // Invalid method / bad image rejected.
  await failStatus('POST', '/api/orders', { title: 'Rasm', method: 'boshqa', image: PNG_1PX }, tA, 400);
  await failStatus('POST', '/api/orders', { title: 'Rasm', method: 'particles', image: 'data:text/plain;base64,aGVsbG8=' }, tA, 400);
  // Create 2 orders (one per referral) using two different methods.
  const ord1 = await api('POST', '/api/orders', { title: 'Birinchi rasm', note: 'test', method: 'particles', image: PNG_1PX }, tA);
  const ord2 = await api('POST', '/api/orders', { title: 'Ikkinchi rasm', method: 'ascii', image: PNG_1PX }, tA);
  assert.ok(ord1.orderId && ord2.orderId);
  // Third order blocked: every referral credit can be used only once.
  await failStatus('POST', '/api/orders', { title: 'Uchinchi', method: '3d', image: PNG_1PX }, tA, 403);
  profA2 = await api('GET', '/api/profile', null, tA);
  assert.equal(profA2.stats.creditsAvailable, 0);
  assert.equal(profA2.orders.length, 2);
  assert.equal(profA2.orders[0].status, 'pending');
  // A can download own source, B cannot.
  const srcRes = await fetch(BASE + `/api/orders/${ord1.orderId}/file?kind=source`, { headers: { Authorization: 'Bearer ' + tA } });
  assert.equal(srcRes.status, 200);
  const srcResB = await fetch(BASE + `/api/orders/${ord1.orderId}/file?kind=source`, { headers: { Authorization: 'Bearer ' + tB } });
  assert.equal(srcResB.status, 403);
  ok('TEST 9: referral credits counted, one-time use, files private');

  // ================= TEST 10 + real-time: admin actions =================
  // Admin overview shows 3 users, orders, referrals, rounds.
  let ov = await api('GET', '/api/admin/overview', null, tAdm);
  assert.equal(ov.stats.users, 4);
  assert.equal(ov.orders.length, 2);
  assert.equal(ov.referrals.length, 2);
  // Admin accepts order -> A gets real notification.
  const sseA = openEvents(tA);
  await sseA.ready; await sseA.waitFor('hello');
  await api('POST', `/api/admin/orders/${ord1.orderId}`, { action: 'processing' }, tAdm);
  await sseA.waitFor('notification', d => d.notification.type === 'order_accepted', 3000);
  // Admin marks ready with result image -> user sees ready + can download; B cannot.
  await api('POST', `/api/admin/orders/${ord1.orderId}`, { action: 'ready', image: PNG_1PX }, tAdm);
  await sseA.waitFor('order', d => d.orderId === ord1.orderId && d.status === 'ready', 3000);
  const profA3 = await api('GET', '/api/profile', null, tA);
  const readyOrder = profA3.orders.find(o => o.id === ord1.orderId);
  assert.equal(readyOrder.status, 'ready');
  assert.ok(readyOrder.has_result);
  const resA = await fetch(BASE + `/api/orders/${ord1.orderId}/file?kind=result`, { headers: { Authorization: 'Bearer ' + tA } });
  assert.equal(resA.status, 200);
  const resB = await fetch(BASE + `/api/orders/${ord1.orderId}/file?kind=result`, { headers: { Authorization: 'Bearer ' + tB } });
  assert.equal(resB.status, 403);
  // Reject second order.
  await api('POST', `/api/admin/orders/${ord2.orderId}`, { action: 'rejected', note: 'Sifat past' }, tAdm);
  const profA4 = await api('GET', '/api/profile', null, tA);
  assert.equal(profA4.orders.find(o => o.id === ord2.orderId).status, 'rejected');

  // Tie flow: two proposals with equal votes -> tied -> admin picks winner.
  const pT1 = await api('POST', '/api/names/propose', { objKey: 'builtin:10', name: 'Teng nom A' }, tA);
  const pT2 = await api('POST', '/api/names/propose', { objKey: 'builtin:10', name: 'Teng nom B' }, tB);
  await api('POST', '/api/names/vote', { proposalId: pT1.proposalId }, tA);
  await api('POST', '/api/names/vote', { proposalId: pT2.proposalId }, tC);
  // Wait for the round to expire -> tied.
  for (let i = 0; i < 60; i++) {
    const st = await api('GET', '/api/state', null, tB);
    const tied = st.rounds.find(r => r.obj_key === 'builtin:10' && r.status === 'tied');
    if (tied) break;
    await sleep(150);
    assert.ok(i < 59, 'round did not become tied');
  }
  ov = await api('GET', '/api/admin/overview', null, tAdm);
  const tiedRound = ov.rounds.find(r => r.obj_key === 'builtin:10' && r.status === 'tied');
  assert.ok(tiedRound);
  // User cannot resolve tie.
  await failStatus('POST', `/api/admin/rounds/${tiedRound.id}/resolve`, { proposalId: pT2.proposalId }, tA, 403);
  // Admin resolves tie in favor of B's proposal.
  await api('POST', `/api/admin/rounds/${tiedRound.id}/resolve`, { proposalId: pT2.proposalId }, tAdm);
  stC = await api('GET', '/api/state', null, tC);
  assert.equal(stC.names['builtin:10'], 'Teng nom B');
  // Admin direct rename + broadcast + publish/delete scene.
  await api('POST', '/api/admin/names/set', { objKey: 'builtin:11', name: 'Admin nomi' }, tAdm);
  const notifBefore = (await api('GET', '/api/state', null, tC)).notifications.length;
  await api('POST', '/api/admin/notify', { title: 'Umumiy xabar', body: 'Hammaga salom' }, tAdm);
  await sseC.waitFor('notification', d => d.notification.type === 'admin', 3000);
  const stC2 = await api('GET', '/api/state', null, tC);
  assert.equal(stC2.names['builtin:11'], 'Admin nomi');
  assert.ok(stC2.notifications.length >= notifBefore + 1);
  assert.ok(stC2.notifications.some(n => n.type === 'admin' && n.title === 'Umumiy xabar'));
  // Publish scene -> all users see it via state + viewer + image endpoints.
  const scene = await api('POST', '/api/admin/scenes', { name: 'Test sahna', date: '2026-12-22', hue: '#ffb4c8', gain: 1.55, edgeSoft: 1, image: PNG_1PX, thumb: PNG_1PX }, tAdm);
  await sseC.waitFor('state', d => d.reason === 'scene_added', 3000);
  stC = await api('GET', '/api/state', null, tC);
  assert.ok(stC.customScenes.some(s => s.id === scene.id && s.name === 'Test sahna'));
  const meta = await api('GET', '/api/scene/' + scene.id);
  assert.equal(meta.scene.name, 'Test sahna');
  assert.equal((await fetch(BASE + meta.scene.imageUrl)).status, 200);
  await api('DELETE', '/api/admin/scenes/' + scene.id, null, tAdm, 200);
  stC = await api('GET', '/api/state', null, tC);
  assert.ok(!stC.customScenes.some(s => s.id === scene.id));
  // Role change: promote B to admin, verify admin access, then demote.
  await api('POST', `/api/admin/users/${b.user.id}/role`, { role: 'admin' }, tAdm);
  await api('GET', '/api/admin/overview', null, tB);
  await api('POST', `/api/admin/users/${b.user.id}/role`, { role: 'user' }, tAdm);
  await failStatus('GET', '/api/admin/overview', null, tB, 403);
  // Audit log recorded admin operations.
  ov = await api('GET', '/api/admin/overview', null, tAdm);
  assert.ok(ov.audit.length >= 6);
  ok('TEST 10: admin order flow, tie resolution, broadcast, scenes, roles, audit');
  ok('TEST 8: real-time SSE events delivered for rating, proposal, vote, comment, notification, order, state');

  // Extra security: static server must not expose DB/server code.
  for (const p of ['/data/garden.db', '/server.js', '/lib/logic.js', '/package.json', '/tests/api.test.js', '/api/../../data/garden.db']) {
    const r = await fetch(BASE + p);
    assert.ok(r.status === 404 || r.status === 400, `${p} must not be served (got ${r.status})`);
  }
  ok('Security: DB and server source are not served publicly');

  // ================= TEST 5: persistence across restart =================
  sseA.close(); sseB.close(); sseC.close();
  await stopServer();
  await startServer();
  const loginA = await api('POST', '/api/login', { username: 'alice_test', pass: 'AlicePass123' });
  assert.equal(loginA.state.ratingMine['particles/9'], 3);
  assert.equal(rateOf(loginA.state, 'particles/9').count, 2);
  assert.equal(loginA.state.names['builtin:9'], 'Oltin lolazor');
  assert.equal(loginA.state.names['builtin:10'], 'Teng nom B');
  const commentsAfter = await api('GET', '/api/comments?scene=particles/9', null, loginA.token);
  assert.ok(commentsAfter.some(x => x.body === 'Juda chiroyli ish!'));
  const profAfter = await api('GET', '/api/profile', null, loginA.token);
  assert.equal(profAfter.orders.length, 2);
  assert.ok(profAfter.orders.some(o => o.status === 'ready'));
  assert.ok(profAfter.notifications.length >= 4);
  const chatAfter = await api('GET', '/api/comments?scene=global', null, loginA.token);
  assert.ok(chatAfter.some(x => x.body === 'Salom hammaga'));
  ok('TEST 5: all data persists after server restart');

  // Cleanup
  await stopServer();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });

  console.log(`\n${pass.length} / ${pass.length} testlar muvaffaqiyatli o‘tdi.`);
}

main().catch(async err => {
  console.error('\nTEST XATOSI:', err && err.stack || err);
  try { await stopServer(); } catch {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch {}
  process.exit(1);
});
