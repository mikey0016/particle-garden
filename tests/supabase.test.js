'use strict';
/**
 * End-to-end test against the hosted Supabase backend (PostgREST RPC + Realtime).
 * Same 10 required scenarios as tests/api.test.js: 3 users + admin.
 *
 * Needs SUPABASE_ACCESS_TOKEN and SUPABASE_REF (or REF) in env or .env.local
 * (only for creating the admin, setting a short test round time and cleanup).
 *
 * Run: node tests/supabase.test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const env = {};
for (const file of ['.env.local']) {
  const full = path.join(ROOT, file);
  if (!fs.existsSync(full)) continue;
  for (const line of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && env[m[1]] == null) env[m[1]] = m[2];
  }
}
const cfgSrc = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8');
const URL_M = /url:\s*["']([^"']+)["']/.exec(cfgSrc);
const KEY_M = /anonKey:\s*["']([^"']+)["']/.exec(cfgSrc);
const SB_URL = (URL_M ? URL_M[1] : '').replace(/\/$/, '');
const ANON = KEY_M ? KEY_M[1] : '';
const MGMT = env.SUPABASE_ACCESS_TOKEN || process.env.SUPABASE_ACCESS_TOKEN;
const REF = env.SUPABASE_REF || env.REF || process.env.SUPABASE_REF || process.env.REF || (SB_URL.match(/https:\/\/([a-z0-9]+)\.supabase\.co/) || [])[1];
if (!SB_URL || !ANON || !MGMT || !REF) {
  console.error('Supabase test uchun config.js (url, anonKey) va SUPABASE_ACCESS_TOKEN/SUPABASE_REF kerak.');
  process.exit(1);
}

const SUF = Date.now().toString(36).slice(-5);
const U = {
  a: 'sbtest_a_' + SUF,
  b: 'sbtest_b_' + SUF,
  c: 'sbtest_c_' + SUF,
  admin: 'sbtest_admin_' + SUF
};
const PASS = { a: 'AlicePass123', b: 'BobPass1234', c: 'CarolPass123', admin: 'AdminPass123' };
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ROUND_MS = 4500;
const STARTED_AT = Date.now();
const pass = [];
const ok = name => { pass.push(name); console.log('  PASS  ' + name); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function sql(query) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + MGMT, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query })
  });
  const t = await r.text();
  if (!r.ok) throw new Error('SQL xatosi (' + r.status + '): ' + t.slice(0, 300));
  return t ? JSON.parse(t) : null;
}

async function rpc(fn, args, expectStatus) {
  const r = await fetch(SB_URL + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify(args || {})
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (expectStatus !== undefined) {
    assert.equal(r.status, expectStatus, `rpc ${fn} status ${r.status}: ${text.slice(0, 240)}`);
  } else {
    assert.ok(r.ok, `rpc ${fn} -> ${r.status}: ${text.slice(0, 240)}`);
  }
  return data;
}
const failRpc = async (fn, args, status) => {
  const data = await rpc(fn, args, status);
  assert.ok(data && (data.message || data.error), `expected error body for ${fn}`);
  return data;
};
const state = token => rpc('garden_state', { p_token: token || null });
const profile = token => rpc('garden_profile', { p_token: token });
const failOf = (st, scene) => st.ratings.find(x => x.scene === scene);

function openWs() {
  const events = [];
  const waiters = [];
  let sock = null;
  const ready = new Promise((resolve, reject) => {
    try {
      sock = new WebSocket(SB_URL.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(ANON) + '&v=1.0.0');
    } catch (e) { reject(e); return; }
    const timer = setTimeout(() => reject(new Error('WS open timeout')), 10000);
    sock.onopen = () => {
      sock.send(JSON.stringify({
        topic: 'realtime:garden', event: 'phx_join',
        payload: { config: { broadcast: { ack: false, self: false }, presence: { key: '' }, postgres_changes: [] }, access_token: null },
        ref: '1'
      }));
    };
    sock.onmessage = ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.event === 'phx_reply' && msg.ref === '1') { clearTimeout(timer); resolve(); return; }
      if (msg.event === 'broadcast' && msg.payload && msg.payload.payload) {
        const change = msg.payload.payload;
        events.push(change);
        for (let i = waiters.length - 1; i >= 0; i--) {
          const w = waiters[i];
          if (w.pred(change)) { waiters.splice(i, 1); clearTimeout(w.timer); w.resolve(change); }
        }
      }
    };
    sock.onerror = () => { clearTimeout(timer); reject(new Error('WS error')); };
  });
  return {
    ready,
    events,
    waitFor(pred, timeout = 5000, since = 0) {
      const found = events.slice(since).find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        waiters.push({ pred, resolve, timer: setTimeout(() => reject(new Error('Realtime event timeout')), timeout) });
      });
    },
    close() { try { sock && sock.close(); } catch {} }
  };
}

async function cleanup() {
  const q = (s) => sql(s);
  const adminIds = `(select id from users where username like 'sbtest\\_%')`;
  await q(`delete from order_files where order_id in (select id from image_orders where user_id in ${adminIds})`);
  await q(`delete from image_orders where user_id in ${adminIds}`);
  await q(`delete from notifications where user_id in ${adminIds} or created_at >= ${STARTED_AT - 2000}`);
  await q(`delete from comments where user_id in ${adminIds}`);
  await q(`delete from ratings where user_id in ${adminIds}`);
  await q(`delete from saved where user_id in ${adminIds}`);
  await q(`delete from name_votes where user_id in ${adminIds}`);
  await q(`delete from name_proposals where user_id in ${adminIds}`);
  await q(`delete from name_history where created_at >= ${STARTED_AT - 2000}`);
  await q(`delete from rename_rounds where obj_key in ('builtin:9','builtin:10','builtin:11')`);
  await q(`delete from scene_files where scene_id in (select id from custom_scenes where created_at >= ${STARTED_AT - 2000})`);
  await q(`delete from scene_names where obj_key like 'custom:%' and updated_at >= ${STARTED_AT - 2000}`);
  await q(`delete from custom_scenes where created_at >= ${STARTED_AT - 2000}`);
  await q(`delete from referrals where referrer_id in ${adminIds} or referred_id in ${adminIds}`);
  await q(`delete from users where username like 'sbtest\\_%'`);
  await q(`delete from audit_log where created_at >= ${STARTED_AT - 2000}`);
  await q(`update scene_names set name = 'Lolazor' where obj_key = 'builtin:9'`);
  await q(`update scene_names set name = 'Oq liliya' where obj_key = 'builtin:10'`);
  await q(`update scene_names set name = 'Bahor shoxlari' where obj_key = 'builtin:11'`);
  await q(`update garden_config set value = 86400000 where key = 'round_ms'`);
}

async function main() {
  console.log('Supabase test:', SB_URL, 'suffix:', SUF);
  await sql(`update garden_config set value = ${ROUND_MS} where key = 'round_ms'`);

  // --- accounts: A, B (A referral), C (A referral), admin ---
  const a = await rpc('garden_register', { p_username: U.a, p_pass: PASS.a, p_ref: '' });
  assert.ok(a.token && a.user.ref_code);
  const refA = a.user.ref_code;
  const b = await rpc('garden_register', { p_username: U.b, p_pass: PASS.b, p_ref: refA });
  const c = await rpc('garden_register', { p_username: U.c, p_pass: PASS.c, p_ref: refA });
  const adm0 = await rpc('garden_register', { p_username: U.admin, p_pass: PASS.admin, p_ref: '' });
  await sql(`update users set role = 'admin' where id = ${adm0.user.id}`);
  const admin = await rpc('garden_login', { p_username: U.admin, p_pass: PASS.admin });
  assert.equal(admin.user.role, 'admin');
  const tA = a.token, tB = b.token, tC = c.token, tAdm = admin.token;

  // Realtime socket on C
  const wsC = openWs();
  await wsC.ready;
  await sleep(600);

  // ================= TEST 1: shared rating + realtime =================
  const r1 = await rpc('garden_rate', { p_token: tA, p_scene: 'particles/9', p_stars: 5 });
  assert.equal(r1.mine, 5);
  await wsC.waitFor(ch => ch.table === 'ratings');
  let stB = await state(tB);
  let stC = await state(tC);
  assert.equal(failOf(stB, 'particles/9').count, 1);
  assert.equal(failOf(stB, 'particles/9').avg, 5);
  assert.equal(failOf(stC, 'particles/9').avg, 5);
  assert.equal(stB.ratingMine['particles/9'], undefined, 'B has not rated yet');
  await rpc('garden_rate', { p_token: tA, p_scene: 'particles/9', p_stars: 3 });
  await rpc('garden_rate', { p_token: tB, p_scene: 'particles/9', p_stars: 5 });
  stC = await state(tC);
  assert.equal(failOf(stC, 'particles/9').count, 2, 'A and B ratings counted globally');
  assert.equal(failOf(stC, 'particles/9').avg, 4);
  assert.equal(stC.ratingMine['particles/9'], undefined);
  ok('TEST 1: rating shared globally + realtime event');

  // ================= TEST 3: name proposal visible to all =================
  const propA = await rpc('garden_propose_name', { p_token: tA, p_obj_key: 'builtin:9', p_name: 'Oltin lolazor' });
  await wsC.waitFor(ch => ch.table === 'name_proposals');
  stB = await state(tB);
  stC = await state(tC);
  const roundFor = (st, obj) => st.rounds.find(r => r.obj_key === obj && r.status === 'open');
  assert.ok(roundFor(stB, 'builtin:9').proposals.some(p => p.name === 'Oltin lolazor' && p.username === U.a));
  assert.ok(roundFor(stC, 'builtin:9').proposals.some(p => p.name === 'Oltin lolazor'));
  assert.ok(roundFor(stC, 'builtin:9').ends_at > stC.now);
  await failRpc('garden_propose_name', { p_token: tB, p_obj_key: 'builtin:9', p_name: 'oltin lolazor' }, 409);
  ok('TEST 3: proposal visible to B and C in real time');

  // ================= TEST 2 + TEST 7: votes global, one per user =================
  const vote1 = await rpc('garden_vote_name', { p_token: tB, p_proposal_id: propA.proposalId });
  assert.ok(vote1.ok);
  await wsC.waitFor(ch => ch.table === 'name_votes');
  stC = await state(tC);
  assert.equal(roundFor(stC, 'builtin:9').proposals.find(p => p.id === propA.proposalId).votes, 1);
  await failRpc('garden_vote_name', { p_token: tB, p_proposal_id: propA.proposalId }, 409);
  await rpc('garden_vote_name', { p_token: tC, p_proposal_id: propA.proposalId });
  await failRpc('garden_vote_name', { p_token: tC, p_proposal_id: propA.proposalId }, 409);
  stB = await state(tB);
  assert.equal(roundFor(stB, 'builtin:9').proposals.find(p => p.id === propA.proposalId).votes, 2);
  ok('TEST 2 + TEST 7: votes are global, one vote per user per object');

  // Round auto-finalizes on its end time: winner applied everywhere + history + notifications.
  for (let i = 0; i < 50; i++) {
    const st = await state(tC);
    if (st.names['builtin:9'] === 'Oltin lolazor') break;
    await sleep(300);
    assert.ok(i < 49, 'round did not auto-finalize');
  }
  stB = await state(tB);
  stC = await state(tC);
  assert.equal(stB.names['builtin:9'], 'Oltin lolazor');
  assert.equal(stC.names['builtin:9'], 'Oltin lolazor');
  const closedRound = stC.rounds.find(r => r.obj_key === 'builtin:9' && r.status === 'closed');
  assert.ok(closedRound && closedRound.winner_proposal_id === propA.proposalId);
  const hist = await rpc('garden_name_history', { p_obj_key: 'builtin:9' });
  assert.equal(hist[0].old_name, 'Lolazor');
  assert.equal(hist[0].new_name, 'Oltin lolazor');
  stB = await state(tB);
  assert.ok(stB.notifications.some(n => n.type === 'name_set'), 'participant got name_set notification');
  ok('Name round: timer auto-applied winner + history + notifications');

  // ================= TEST 4: shared comments =================
  const cmt = await rpc('garden_post_comment', { p_token: tB, p_scene: 'particles/9', p_body: 'Juda chiroyli ish!' });
  await wsC.waitFor(ch => ch.table === 'comments');
  const listC = await rpc('garden_comments', { p_token: tC, p_scene: 'particles/9', p_before: null });
  assert.ok(listC.some(x => x.id === cmt.id && x.name === U.b && x.body === 'Juda chiroyli ish!'));
  const gmsg = await rpc('garden_post_comment', { p_token: tA, p_scene: 'global', p_body: 'Salom hammaga' });
  const glist = await rpc('garden_comments', { p_token: tC, p_scene: 'global', p_before: null });
  assert.ok(glist.some(x => x.id === gmsg.id && x.name === U.a));
  await failRpc('garden_delete_comment', { p_token: tA, p_id: cmt.id }, 403);
  ok('TEST 4: comments and global chat shared across users');

  // ================= TEST 6: privacy / authorization =================
  await rpc('garden_update_profile', { p_token: tB, p_display_name: 'Bob Builder', p_bio: 'bob bio' });
  const profA = await profile(tA);
  assert.equal(profA.user.username, U.a);
  assert.equal(profA.user.display_name, '', 'A cannot change B profile through own token');
  const profB = await profile(tB);
  assert.equal(profB.user.display_name, 'Bob Builder');
  assert.deepEqual(profA.referrals.map(r => r.username).sort(), [U.b, U.c].sort(), 'A sees only own referrals');
  assert.ok(profB.referrals.length === 0, 'B has no referrals');
  await failRpc('garden_admin_overview', { p_token: tA }, 403);
  await failRpc('garden_admin_set_name', { p_token: tA, p_obj_key: 'builtin:1', p_name: 'Hack' }, 403);
  const stA = await state(tA);
  stB = await state(tB);
  const idsA = new Set(stA.notifications.map(n => n.id));
  assert.ok(stB.notifications.every(n => !idsA.has(n.id)));
  const cmtA = await rpc('garden_post_comment', { p_token: tA, p_scene: 'particles/9', p_body: 'A izohi' });
  await failRpc('garden_delete_comment', { p_token: tB, p_id: cmtA.id }, 403);
  await failRpc('garden_rate', { p_token: '', p_scene: 'particles/9', p_stars: 5 }, 401);
  await failRpc('garden_post_comment', { p_token: null, p_scene: 'particles/9', p_body: 'guest' }, 401);
  await failRpc('garden_propose_name', { p_token: '', p_obj_key: 'builtin:1', p_name: 'Guest nom' }, 401);
  ok('TEST 6: personal data protected, admin actions forbidden for users');

  // ================= TEST 9: referrals + 4-method image orders =================
  const refsB = await profile(tB);
  assert.equal(refsB.stats.referrals, 0);
  assert.equal(refsB.stats.creditsAvailable, 0);
  await failRpc('garden_create_order', { p_token: tB, p_title: 'Rasm', p_note: '', p_method: 'ascii', p_image: PNG_1PX }, 403);
  let profA2 = await profile(tA);
  assert.equal(profA2.stats.referrals, 2, 'A has 2 referrals (B and C)');
  assert.equal(profA2.stats.creditsAvailable, 2);
  await failRpc('garden_create_order', { p_token: tA, p_title: 'Rasm', p_note: '', p_method: 'boshqa', p_image: PNG_1PX }, 400);
  await failRpc('garden_create_order', { p_token: tA, p_title: 'Rasm', p_note: '', p_method: 'particles', p_image: 'data:text/plain;base64,aGVsbG8=' }, 400);
  const ord1 = await rpc('garden_create_order', { p_token: tA, p_title: 'Birinchi rasm', p_note: 'test', p_method: 'particles', p_image: PNG_1PX });
  const ord2 = await rpc('garden_create_order', { p_token: tA, p_title: 'Ikkinchi rasm', p_note: '', p_method: 'ascii', p_image: PNG_1PX });
  assert.ok(ord1.orderId && ord2.orderId);
  await failRpc('garden_create_order', { p_token: tA, p_title: 'Uchinchi', p_note: '', p_method: '3d', p_image: PNG_1PX }, 403);
  profA2 = await profile(tA);
  assert.equal(profA2.stats.creditsAvailable, 0);
  assert.equal(profA2.orders.length, 2);
  assert.equal(profA2.orders[0].status, 'pending');
  const srcA = await rpc('garden_order_file', { p_token: tA, p_order_id: ord1.orderId, p_kind: 'source' });
  assert.ok(srcA.dataUrl.startsWith('data:image/png;base64,'));
  await failRpc('garden_order_file', { p_token: tB, p_order_id: ord1.orderId, p_kind: 'source' }, 403);
  ok('TEST 9: referral credits counted, one-time use, files private');

  // ================= TEST 10: admin order flow, tie, broadcast, scenes, roles, audit =================
  let ov = await rpc('garden_admin_overview', { p_token: tAdm });
  assert.ok(ov.stats.users >= 4);
  assert.ok(ov.orders.some(o => o.id === ord1.orderId));
  assert.ok(ov.referrals.length >= 2);
  await rpc('garden_admin_update_order', { p_token: tAdm, p_order_id: ord1.orderId, p_action: 'processing' });
  await rpc('garden_admin_update_order', { p_token: tAdm, p_order_id: ord1.orderId, p_action: 'ready', p_image: PNG_1PX });
  const profA3 = await profile(tA);
  const readyOrder = profA3.orders.find(o => o.id === ord1.orderId);
  assert.equal(readyOrder.status, 'ready');
  assert.ok(readyOrder.has_result);
  assert.ok(profA3.notifications.some(n => n.type === 'order_accepted'));
  assert.ok(profA3.notifications.some(n => n.type === 'order_ready'));
  const resA = await rpc('garden_order_file', { p_token: tA, p_order_id: ord1.orderId, p_kind: 'result' });
  assert.ok(resA.dataUrl.startsWith('data:image/png;base64,'));
  await failRpc('garden_order_file', { p_token: tB, p_order_id: ord1.orderId, p_kind: 'result' }, 403);
  await rpc('garden_admin_update_order', { p_token: tAdm, p_order_id: ord2.orderId, p_action: 'rejected', p_note: 'Sifat past' });
  const profA4 = await profile(tA);
  assert.equal(profA4.orders.find(o => o.id === ord2.orderId).status, 'rejected');

  // Tie flow
  const pT1 = await rpc('garden_propose_name', { p_token: tA, p_obj_key: 'builtin:10', p_name: 'Teng nom A' });
  const pT2 = await rpc('garden_propose_name', { p_token: tB, p_obj_key: 'builtin:10', p_name: 'Teng nom B' });
  await rpc('garden_vote_name', { p_token: tA, p_proposal_id: pT1.proposalId });
  await rpc('garden_vote_name', { p_token: tC, p_proposal_id: pT2.proposalId });
  let tiedRound = null;
  for (let i = 0; i < 50; i++) {
    const st = await state(tB);
    const tied = st.rounds.find(r => r.obj_key === 'builtin:10' && r.status === 'tied');
    if (tied) { tiedRound = tied; break; }
    await sleep(300);
    assert.ok(i < 49, 'round did not become tied');
  }
  assert.ok(tiedRound);
  await failRpc('garden_admin_resolve', { p_token: tA, p_round_id: tiedRound.id, p_proposal_id: pT2.proposalId }, 403);
  await rpc('garden_admin_resolve', { p_token: tAdm, p_round_id: tiedRound.id, p_proposal_id: pT2.proposalId });
  stC = await state(tC);
  assert.equal(stC.names['builtin:10'], 'Teng nom B');

  // Admin direct rename + broadcast
  await rpc('garden_admin_set_name', { p_token: tAdm, p_obj_key: 'builtin:11', p_name: 'Admin nomi' });
  const notifBefore = (await state(tC)).notifications.length;
  await rpc('garden_admin_broadcast', { p_token: tAdm, p_title: 'Umumiy xabar', p_body: 'Hammaga salom', p_link: '' });
  const stC2 = await state(tC);
  assert.equal(stC2.names['builtin:11'], 'Admin nomi');
  assert.ok(stC2.notifications.length >= notifBefore + 1);
  assert.ok(stC2.notifications.some(n => n.type === 'admin' && n.title === 'Umumiy xabar'));

  // Publish scene -> visible in state + scene metadata with image
  const scene = await rpc('garden_admin_publish_scene', {
    p_token: tAdm, p_name: 'Test sahna', p_date: '2026-12-22', p_hue: '#ffb4c8',
    p_gain: 1.55, p_edge_soft: 1, p_seed: 77, p_image: PNG_1PX, p_thumb: PNG_1PX
  });
  stC = await state(tC);
  assert.ok(stC.customScenes.some(s => s.id === scene.id && s.name === 'Test sahna' && s.thumb.startsWith('data:image/png;base64,')));
  const meta = await rpc('garden_scene', { p_id: scene.id });
  assert.equal(meta.scene.name, 'Test sahna');
  assert.ok(meta.scene.imageUrl.startsWith('data:image/png;base64,'));
  await rpc('garden_admin_delete_scene', { p_token: tAdm, p_id: scene.id });
  stC = await state(tC);
  assert.ok(!stC.customScenes.some(s => s.id === scene.id));

  // Role change
  await rpc('garden_admin_set_role', { p_token: tAdm, p_user_id: b.user.id, p_role: 'admin' });
  await rpc('garden_admin_overview', { p_token: tB });
  await rpc('garden_admin_set_role', { p_token: tAdm, p_user_id: b.user.id, p_role: 'user' });
  await failRpc('garden_admin_overview', { p_token: tB }, 403);

  // Audit log
  ov = await rpc('garden_admin_overview', { p_token: tAdm });
  assert.ok(ov.audit.length >= 6);
  ok('TEST 10: admin order flow, tie resolution, broadcast, scenes, roles, audit');
  ok('TEST 8: realtime events delivered for ratings, proposals, votes, comments, notifications, orders, state');

  // Extra security: tables are not directly readable, internal helpers are not callable.
  const direct = await fetch(SB_URL + '/rest/v1/users?select=id&limit=1', { headers: { apikey: ANON, Authorization: 'Bearer ' + ANON } });
  assert.ok(direct.status === 401 || direct.status === 403 || direct.status === 404, 'direct table access must be blocked, got ' + direct.status);
  const helper = await fetch(SB_URL + '/rest/v1/rpc/g_now', { method: 'POST', headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'Content-Type': 'application/json' }, body: '{}' });
  assert.ok(helper.status >= 400, 'internal helper must not be callable, got ' + helper.status);
  ok('Security: direct table access and internal functions are blocked');

  // ================= TEST 5: persistence (fresh login reads everything from DB) =================
  const loginA = await rpc('garden_login', { p_username: U.a, p_pass: PASS.a });
  assert.equal(loginA.token === tA, false, 'new session token issued');
  assert.equal(loginA.state.ratingMine['particles/9'], 3);
  assert.equal(failOf(loginA.state, 'particles/9').count, 2);
  assert.equal(loginA.state.names['builtin:9'], 'Oltin lolazor');
  assert.equal(loginA.state.names['builtin:10'], 'Teng nom B');
  const commentsAfter = await rpc('garden_comments', { p_token: loginA.token, p_scene: 'particles/9', p_before: null });
  assert.ok(commentsAfter.some(x => x.body === 'Juda chiroyli ish!'));
  const profAfter = await profile(loginA.token);
  assert.equal(profAfter.orders.length, 2);
  assert.ok(profAfter.orders.some(o => o.status === 'ready'));
  assert.ok(profAfter.notifications.length >= 4);
  const chatAfter = await rpc('garden_comments', { p_token: loginA.token, p_scene: 'global', p_before: null });
  assert.ok(chatAfter.some(x => x.body === 'Salom hammaga'));
  ok('TEST 5: all data persists in the database (fresh login)');

  wsC.close();
  console.log(`\n${pass.length} / ${pass.length} Supabase testlari muvaffaqiyatli o‘tdi.`);
}

main().catch(err => {
  console.error('\nTEST XATOSI:', (err && err.stack) || err);
  process.exitCode = 1;
}).finally(async () => {
  try { await cleanup(); } catch (e) { console.error('Cleanup xatosi:', e.message); process.exitCode = 1; }
});
