'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { tx } = require('./db');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (status, message) => { throw new HttpError(status, message); };

// ---------- validation helpers ----------
const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;
const SCENE_RE = /^(?:(?:particles|classic|ascii|3d)\/(?:[1-9]|[12][0-9]|3[0-3])|custom\/[a-z0-9]{3,32})$/;
const OBJ_RE = /^(?:builtin:(?:[1-9]|[12][0-9]|3[0-3])|custom:[a-z0-9]{3,32})$/;
const METHODS = ['particles', 'classic', 'ascii', '3d'];

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, max);
}

function validateUsername(username) {
  const u = String(username == null ? '' : username).trim();
  if (!USERNAME_RE.test(u)) fail(400, 'Login 3–24 belgidan iborat bo‘lsin (harflar, raqamlar, _).');
  return u;
}

function validatePassword(pass) {
  if (typeof pass !== 'string' || pass.length < 8 || pass.length > 72) fail(400, 'Parol 8–72 belgidan iborat bo‘lsin.');
  return pass;
}

function validateScene(scene) {
  const s = String(scene == null ? '' : scene);
  if (!SCENE_RE.test(s)) fail(400, 'Noto‘g‘ri obyekt.');
  return s;
}

function validateObjKey(objKey) {
  const k = String(objKey == null ? '' : objKey);
  if (!OBJ_RE.test(k)) fail(400, 'Noto‘g‘ri obyekt.');
  return k;
}

function validateObjName(name) {
  const n = cleanText(name, 60);
  const len = [...n].length;
  if (len < 2 || len > 60) fail(400, 'Nom 2–60 belgidan iborat bo‘lsin.');
  if (/[<>]/.test(n)) fail(400, 'Nomda < yoki > belgilaridan foydalanmang.');
  return n;
}

// ---------- auth ----------
function hashPassword(pass) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pass, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(pass, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const a = Buffer.from(parts[2], 'hex');
  const b = crypto.scryptSync(pass, parts[1], 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const tokenHash = token => crypto.createHash('sha256').update(String(token)).digest('hex');

function newRefCode(db) {
  for (let i = 0; i < 20; i++) {
    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    if (!db.prepare('SELECT 1 FROM users WHERE ref_code = ?').get(code)) return code;
  }
  return crypto.randomBytes(6).toString('hex').toUpperCase();
}

function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_seen) VALUES (?, ?, ?, ?)')
    .run(tokenHash(token), userId, now, now);
  return token;
}

function getUserByToken(db, token) {
  if (!token) return null;
  const row = db.prepare(`SELECT u.id, u.username, u.role, u.display_name, u.bio, u.avatar, u.ref_code, u.created_at, s.token_hash
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(tokenHash(token));
  if (!row) return null;
  const { token_hash, ...user } = row;
  db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(Date.now(), token_hash);
  return user;
}

function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    display_name: u.display_name || '',
    bio: u.bio || '',
    avatar: u.avatar || '',
    ref_code: u.ref_code,
    created_at: u.created_at
  };
}

function ensureAdmin(db, username, password) {
  const name = validateUsername(username);
  const pass = validatePassword(password);
  const now = Date.now();
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(name);
  if (existing) {
    db.prepare('UPDATE users SET role = ?, pass_hash = ? WHERE id = ?').run('admin', hashPassword(pass), existing.id);
    return existing.id;
  }
  const info = db.prepare(`INSERT INTO users (username, pass_hash, role, display_name, bio, avatar, ref_code, created_at)
    VALUES (?, ?, 'admin', '', '', '', ?, ?)`).run(name, hashPassword(pass), newRefCode(db), now);
  return Number(info.lastInsertRowid);
}

// ---------- notifications / audit ----------
function notify(db, hub, userId, { type, title, body = '', link = '' }) {
  const now = Date.now();
  const info = db.prepare('INSERT INTO notifications (user_id, type, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, type, title, body, link, now);
  const notification = { id: Number(info.lastInsertRowid), type, title, body, link, read_at: null, created_at: now };
  const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId).n;
  if (hub) hub.toUser(userId, 'notification', { notification, unread });
  return notification;
}

function audit(db, actorId, action, target = '', details = '') {
  db.prepare('INSERT INTO audit_log (actor_id, action, target, details, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(actorId, action, String(target), typeof details === 'string' ? details : JSON.stringify(details), Date.now());
}

// ---------- state ----------
function currentName(db, objKey) {
  const row = db.prepare('SELECT name FROM scene_names WHERE obj_key = ?').get(objKey);
  if (row) return row.name;
  if (objKey.startsWith('custom:')) {
    const c = db.prepare('SELECT name FROM custom_scenes WHERE id = ?').get(objKey.slice(7));
    if (c) return c.name;
  }
  return null;
}

function getRounds(db, user, includeAll = false) {
  const now = Date.now();
  const rounds = includeAll
    ? db.prepare('SELECT * FROM rename_rounds ORDER BY id DESC LIMIT 200').all()
    : db.prepare(`SELECT * FROM rename_rounds
        WHERE status IN ('open','tied') OR (status = 'closed' AND closed_at > ?)
        ORDER BY id DESC`).all(now - 24 * 3600 * 1000);
  const propStmt = db.prepare(`SELECT p.id, p.round_id, p.user_id, p.name, p.created_at, u.username,
      (SELECT COUNT(*) FROM name_votes v WHERE v.proposal_id = p.id) AS votes
    FROM name_proposals p JOIN users u ON u.id = p.user_id
    WHERE p.round_id = ? ORDER BY votes DESC, p.id ASC`);
  const myVoteStmt = db.prepare('SELECT proposal_id FROM name_votes WHERE round_id = ? AND user_id = ?');
  return rounds.map(r => ({
    id: r.id,
    obj_key: r.obj_key,
    started_at: r.started_at,
    ends_at: r.ends_at,
    status: r.status,
    winner_proposal_id: r.winner_proposal_id,
    resolved_by: r.resolved_by,
    closed_at: r.closed_at,
    my_vote: user ? (myVoteStmt.get(r.id, user.id)?.proposal_id || null) : null,
    proposals: propStmt.all(r.id).map(p => ({ ...p }))
  }));
}

function getCustomScenes(db) {
  return db.prepare(`SELECT id, name, date, hue, gain, edge_soft, seed, created_at FROM custom_scenes
    ORDER BY (date || '') DESC, created_at DESC`).all().map(s => ({
      id: s.id,
      name: s.name,
      date: s.date,
      hue: s.hue,
      gain: s.gain,
      edge_soft: s.edge_soft,
      seed: s.seed,
      created: s.created_at,
      thumb: `/api/scene-thumb/${encodeURIComponent(s.id)}`
    }));
}

function buildState(db, user) {
  const now = Date.now();
  const ratings = db.prepare('SELECT scene, COUNT(*) AS count, AVG(stars) AS avg FROM ratings GROUP BY scene').all()
    .map(r => ({ scene: r.scene, count: r.count, avg: r.avg }));
  const counts = db.prepare('SELECT scene, COUNT(*) AS n FROM comments GROUP BY scene').all();
  const names = {};
  for (const row of db.prepare('SELECT obj_key, name FROM scene_names').all()) names[row.obj_key] = row.name;

  const state = {
    now,
    ratings,
    commentsCount: Object.fromEntries(counts.map(c => [c.scene, c.n])),
    names,
    rounds: getRounds(db, user),
    customScenes: getCustomScenes(db),
    me: null,
    ratingMine: {},
    saved: [],
    notifications: [],
    unread: 0
  };

  if (user) {
    state.me = { ...publicUser(user), unread: 0 };
    state.ratingMine = Object.fromEntries(
      db.prepare('SELECT scene, stars FROM ratings WHERE user_id = ?').all(user.id).map(r => [r.scene, r.stars])
    );
    state.saved = db.prepare('SELECT scene FROM saved WHERE user_id = ? ORDER BY created_at DESC').all(user.id).map(r => r.scene);
    state.notifications = db.prepare(`SELECT id, type, title, body, link, read_at, created_at FROM notifications
      WHERE user_id = ? ORDER BY id DESC LIMIT 50`).all(user.id).map(n => ({ ...n }));
    state.unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).n;
    state.me.unread = state.unread;
  }
  return state;
}

// ---------- users ----------
function registerUser(db, hub, { username, pass, ref }) {
  const name = validateUsername(username);
  const password = validatePassword(pass);
  const refCode = String(ref == null ? '' : ref).trim().toUpperCase().slice(0, 32);
  const now = Date.now();

  const result = tx(db, () => {
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(name)) fail(409, 'Bu login allaqachon band.');
    const info = db.prepare(`INSERT INTO users (username, pass_hash, role, display_name, bio, avatar, ref_code, created_at)
      VALUES (?, ?, 'user', '', '', '', ?, ?)`).run(name, hashPassword(password), newRefCode(db), now);
    const userId = Number(info.lastInsertRowid);
    let referredBy = null;
    if (refCode) {
      const refUser = db.prepare('SELECT id, username FROM users WHERE ref_code = ?').get(refCode);
      if (refUser && refUser.id !== userId) {
        db.prepare('INSERT INTO referrals (referrer_id, referred_id, created_at) VALUES (?, ?, ?)').run(refUser.id, userId, now);
        referredBy = refUser;
      }
    }
    return { userId, referredBy };
  });

  if (result.referredBy) {
    notify(db, hub, result.referredBy.id, {
      type: 'referral',
      title: 'Yangi referal muvaffaqiyatli ro‘yxatdan o‘tdi',
      body: `@${name} sizning havolangiz orqali qo‘shildi. Sizga 1 ta rasm buyurtma imkoniyati qo‘shildi.`,
      link: '/profile#orders'
    });
    hub.toAdmins('admin', { reason: 'referral' });
  }
  const token = createSession(db, result.userId);
  return { token, userId: result.userId };
}

function loginUser(db, { username, pass }) {
  const name = String(username == null ? '' : username).trim();
  const password = typeof pass === 'string' ? pass : '';
  if (!name || !password) fail(400, 'Login va parolni kiriting.');
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(name);
  if (!row || !verifyPassword(password, row.pass_hash)) fail(401, 'Login yoki parol xato.');
  const token = createSession(db, row.id);
  return { token, userId: row.id };
}

function importLocalData(db, user, { ratings, saved }) {
  const now = Date.now();
  let importedRatings = 0, importedSaved = 0;
  tx(db, () => {
    if (ratings && typeof ratings === 'object') {
      for (const [scene, stars] of Object.entries(ratings)) {
        if (!SCENE_RE.test(scene)) continue;
        const s = Math.round(Number(stars));
        if (!(s >= 1 && s <= 5)) continue;
        const r = db.prepare(`INSERT INTO ratings (user_id, scene, stars, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, scene) DO NOTHING`).run(user.id, scene, s, now);
        importedRatings += Number(r.changes || 0);
      }
    }
    if (Array.isArray(saved)) {
      for (const scene of saved) {
        if (!SCENE_RE.test(scene)) continue;
        const r = db.prepare(`INSERT INTO saved (user_id, scene, created_at) VALUES (?, ?, ?)
          ON CONFLICT(user_id, scene) DO NOTHING`).run(user.id, scene, now);
        importedSaved += Number(r.changes || 0);
      }
    }
  });
  return { importedRatings, importedSaved };
}

// ---------- ratings / saved ----------
function rateScene(db, hub, user, scene, stars) {
  const s = validateScene(scene);
  const val = Math.round(Number(stars));
  if (!(val >= 1 && val <= 5)) fail(400, 'Baho 1 dan 5 gacha bo‘lsin.');
  db.prepare(`INSERT INTO ratings (user_id, scene, stars, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, scene) DO UPDATE SET stars = excluded.stars, updated_at = excluded.updated_at`)
    .run(user.id, s, val, Date.now());
  const agg = db.prepare('SELECT COUNT(*) AS count, AVG(stars) AS avg FROM ratings WHERE scene = ?').get(s);
  const payload = { scene: s, count: agg.count, avg: agg.avg };
  if (hub) hub.broadcast('rating', payload);
  return { ...payload, mine: val };
}

function toggleSaved(db, user, scene) {
  const s = validateScene(scene);
  let on;
  tx(db, () => {
    const exists = db.prepare('SELECT 1 FROM saved WHERE user_id = ? AND scene = ?').get(user.id, s);
    if (exists) {
      db.prepare('DELETE FROM saved WHERE user_id = ? AND scene = ?').run(user.id, s);
      on = false;
    } else {
      db.prepare('INSERT INTO saved (user_id, scene, created_at) VALUES (?, ?, ?)').run(user.id, s, Date.now());
      on = true;
    }
  });
  const list = db.prepare('SELECT scene FROM saved WHERE user_id = ? ORDER BY created_at DESC').all(user.id).map(r => r.scene);
  return { scene: s, saved: on, list };
}

// ---------- comments / chat ----------
function listComments(db, user, scene, before) {
  const s = scene === 'global' ? 'global' : validateScene(scene);
  const beforeId = Number(before) || 0;
  const rows = beforeId > 0
    ? db.prepare(`SELECT c.id, c.scene, c.user_id, c.body, c.created_at, u.username AS name
        FROM comments c JOIN users u ON u.id = c.user_id
        WHERE c.scene = ? AND c.id < ? ORDER BY c.id DESC LIMIT 60`).all(s, beforeId)
    : db.prepare(`SELECT c.id, c.scene, c.user_id, c.body, c.created_at, u.username AS name
        FROM comments c JOIN users u ON u.id = c.user_id
        WHERE c.scene = ? ORDER BY c.id DESC LIMIT 60`).all(s);
  return rows.reverse().map(r => ({
    id: r.id,
    scene: r.scene,
    name: r.name,
    body: r.body,
    created_at: r.created_at,
    mine: !!(user && (user.id === r.user_id || user.role === 'admin'))
  }));
}

function postComment(db, hub, user, scene, body) {
  const s = scene === 'global' ? 'global' : validateScene(scene);
  const text = cleanText(body, 800);
  if (!text) fail(400, 'Xabar bo‘sh bo‘lmasin.');
  const now = Date.now();
  const info = db.prepare('INSERT INTO comments (scene, user_id, body, created_at) VALUES (?, ?, ?, ?)').run(s, user.id, text, now);
  if (hub) hub.broadcast('comment', { scene: s });
  return { id: Number(info.lastInsertRowid), scene: s, name: user.username, body: text, created_at: now, mine: true };
}

function deleteComment(db, hub, user, id) {
  const commentId = Number(id);
  const row = db.prepare('SELECT id, scene, user_id FROM comments WHERE id = ?').get(commentId);
  if (!row) fail(404, 'Izoh topilmadi.');
  if (row.user_id !== user.id && user.role !== 'admin') fail(403, 'Bu izohni o‘chirish huquqingiz yo‘q.');
  db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
  if (hub) hub.broadcast('comment', { scene: row.scene });
  return { ok: true };
}

// ---------- rename system (24h voting per object) ----------
function ensureObjectExists(db, objKey) {
  if (objKey.startsWith('builtin:')) {
    if (!currentName(db, objKey)) fail(404, 'Obyekt topilmadi.');
  } else {
    const id = objKey.slice(7);
    const exists = db.prepare('SELECT 1 FROM custom_scenes WHERE id = ?').get(id) || currentName(db, objKey);
    if (!exists) fail(404, 'Obyekt topilmadi.');
  }
}

function objLink(objKey) {
  if (objKey.startsWith('builtin:')) return '/index.html#particles/' + objKey.slice(8);
  return '/index.html#custom/' + objKey.slice(7);
}

function proposeName(db, hub, cfg, user, objKeyRaw, nameRaw) {
  const objKey = validateObjKey(objKeyRaw);
  const name = validateObjName(nameRaw);
  ensureObjectExists(db, objKey);

  // Close any expired rounds first.
  finalizeDueRounds(db, hub, cfg);

  const result = tx(db, () => {
    const now = Date.now();
    const cur = currentName(db, objKey);
    if (cur && cur.toLowerCase() === name.toLowerCase()) fail(400, 'Bu nom allaqachon amalda.');

    let round = db.prepare("SELECT * FROM rename_rounds WHERE obj_key = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(objKey);
    if (round && round.ends_at <= now) {
      finalizeRoundInternal(db, hub, cfg, round.id, { actorId: user.id });
      round = null;
    }
    const tied = db.prepare("SELECT id FROM rename_rounds WHERE obj_key = ? AND status = 'tied' LIMIT 1").get(objKey);
    if (tied) fail(409, 'Ovozlar teng. Admin g‘olibni tanlashini kuting.');

    if (!round) {
      const endsAt = now + cfg.roundMs;
      const info = db.prepare("INSERT INTO rename_rounds (obj_key, started_at, ends_at, status) VALUES (?, ?, ?, 'open')")
        .run(objKey, now, endsAt);
      round = db.prepare('SELECT * FROM rename_rounds WHERE id = ?').get(Number(info.lastInsertRowid));
    }

    const dup = db.prepare('SELECT 1 FROM name_proposals WHERE round_id = ? AND lower(name) = lower(?)').get(round.id, name);
    if (dup) fail(409, 'Bu nom allaqachon taklif qilingan.');

    const info = db.prepare('INSERT INTO name_proposals (round_id, obj_key, user_id, name, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(round.id, objKey, user.id, name, now);
    return { roundId: round.id, proposalId: Number(info.lastInsertRowid) };
  });

  notify(db, hub, user.id, {
    type: 'name_proposal',
    title: 'Nom taklifingiz qabul qilindi',
    body: `"${name}" taklifi ovoz berishga qo‘yildi. Ovoz berish 24 soat davom etadi.`,
    link: objLink(objKey)
  });
  if (hub) hub.broadcast('name', { objKey, roundId: result.roundId });
  return { ok: true, proposalId: result.proposalId, roundId: result.roundId };
}

function voteName(db, hub, cfg, user, proposalIdRaw) {
  const proposalId = Number(proposalIdRaw);
  if (!Number.isInteger(proposalId) || proposalId <= 0) fail(400, 'Taklif topilmadi.');
  finalizeDueRounds(db, hub, cfg);

  const result = tx(db, () => {
    const now = Date.now();
    const proposal = db.prepare(`SELECT p.id, p.round_id, p.obj_key, p.name, r.status, r.ends_at
      FROM name_proposals p JOIN rename_rounds r ON r.id = p.round_id WHERE p.id = ?`).get(proposalId);
    if (!proposal) fail(404, 'Taklif topilmadi.');
    if (proposal.status !== 'open') fail(409, 'Bu obyekt uchun ovoz berish yakunlangan.');
    if (proposal.ends_at <= now) fail(409, 'Ovoz berish muddati tugagan.');

    const existing = db.prepare('SELECT proposal_id FROM name_votes WHERE round_id = ? AND user_id = ?')
      .get(proposal.round_id, user.id);
    if (existing) fail(409, 'Siz bu obyekt uchun allaqachon ovoz bergansiz. Har bir foydalanuvchi faqat bir marta ovoz beradi.');

    db.prepare('INSERT INTO name_votes (round_id, user_id, proposal_id, created_at) VALUES (?, ?, ?, ?)')
      .run(proposal.round_id, user.id, proposal.id, now);
    return { objKey: proposal.obj_key, roundId: proposal.round_id };
  });

  if (hub) hub.broadcast('name', { objKey: result.objKey, roundId: result.roundId });
  return { ok: true, proposalId, roundId: result.roundId };
}

function finalizeRoundInternal(db, hub, cfg, roundId, { actorId = null, forceWinnerId = null, cancel = false } = {}) {
  const now = Date.now();
  const round = db.prepare('SELECT * FROM rename_rounds WHERE id = ?').get(roundId);
  if (!round || round.status === 'closed') return;

  const proposals = db.prepare(`SELECT p.id, p.user_id, p.name,
      (SELECT COUNT(*) FROM name_votes v WHERE v.proposal_id = p.id) AS votes
    FROM name_proposals p WHERE p.round_id = ? ORDER BY votes DESC, p.id ASC`).all(roundId);

  const participantIds = new Set();
  for (const p of proposals) participantIds.add(p.user_id);
  for (const v of db.prepare('SELECT DISTINCT user_id FROM name_votes WHERE round_id = ?').all(roundId)) participantIds.add(v.user_id);

  let winner = null;
  if (forceWinnerId) {
    winner = proposals.find(p => p.id === Number(forceWinnerId));
    if (!winner) fail(400, 'Tanlangan taklif bu ovoz berishga tegishli emas.');
  } else if (!cancel && proposals.length > 0) {
    const top = proposals[0].votes;
    if (top > 0) {
      const leaders = proposals.filter(p => p.votes === top);
      if (leaders.length > 1) {
        db.prepare("UPDATE rename_rounds SET status = 'tied' WHERE id = ?").run(roundId);
        for (const uid of participantIds) {
          notify(db, hub, uid, {
            type: 'name_tie',
            title: 'Ovozlar teng — g‘olib admin tomonidan tanlanadi',
            body: `"${currentName(db, round.obj_key) || round.obj_key}" obyekti uchun ${leaders.map(l => `"${l.name}"`).join(' va ')} teng ovoz oldi.`,
            link: objLink(round.obj_key)
          });
        }
        return;
      }
      winner = proposals[0];
    }
  }

  let oldName = currentName(db, round.obj_key);
  if (winner) {
    const newName = winner.name;
    db.prepare(`INSERT INTO scene_names (obj_key, name, updated_at, updated_by) VALUES (?, ?, ?, ?)
      ON CONFLICT(obj_key) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(round.obj_key, newName, now, actorId);
    if (round.obj_key.startsWith('custom:')) {
      db.prepare('UPDATE custom_scenes SET name = ? WHERE id = ?').run(newName, round.obj_key.slice(7));
    }
    db.prepare('INSERT INTO name_history (obj_key, old_name, new_name, proposal_id, decided_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(round.obj_key, oldName, newName, winner.id, actorId, now);
    db.prepare("UPDATE rename_rounds SET status = 'closed', winner_proposal_id = ?, resolved_by = ?, closed_at = ? WHERE id = ?")
      .run(winner.id, actorId, now, roundId);

    for (const uid of participantIds) {
      notify(db, hub, uid, {
        type: 'name_set',
        title: uid === winner.user_id ? 'Taklifingiz g‘olib bo‘ldi!' : 'Yangi nom o‘rnatildi',
        body: `"${oldName || '—'}" nomi "${newName}" ga o‘zgartirildi.`,
        link: objLink(round.obj_key)
      });
    }
  } else {
    db.prepare("UPDATE rename_rounds SET status = 'closed', closed_at = ? WHERE id = ?").run(now, roundId);
  }

  // Round finished notification to participants.
  for (const uid of participantIds) {
    if (!winner) {
      notify(db, hub, uid, {
        type: 'name_vote_end',
        title: 'Ovoz berish yakunlandi',
        body: 'Ovoz berish yakunlandi, nom o‘zgartirilmadi.',
        link: objLink(round.obj_key)
      });
    }
  }
  if (hub) hub.broadcast('state', { reason: 'name_finalized', objKey: round.obj_key });
}

function finalizeDueRounds(db, hub, cfg) {
  const due = db.prepare("SELECT id FROM rename_rounds WHERE status = 'open' AND ends_at <= ?").all(Date.now());
  for (const row of due) {
    tx(db, () => finalizeRoundInternal(db, hub, cfg, row.id, {}));
  }
  return due.length;
}

function resolveTiedRound(db, hub, cfg, admin, roundId, proposalIdRaw) {
  const id = Number(roundId);
  const proposalId = Number(proposalIdRaw);
  tx(db, () => {
    const round = db.prepare('SELECT * FROM rename_rounds WHERE id = ?').get(id);
    if (!round) fail(404, 'Ovoz berish topilmadi.');
    if (round.status !== 'tied') fail(409, 'Bu ovoz berish tenglik holatida emas.');
    finalizeRoundInternal(db, hub, cfg, id, { actorId: admin.id, forceWinnerId: proposalId });
  });
  audit(db, admin.id, 'resolve_tie', `round:${id}`, { proposalId });
  if (hub) { hub.broadcast('state', { reason: 'name_resolved' }); hub.toAdmins('admin', { reason: 'round' }); }
  return { ok: true };
}

function adminSetName(db, hub, admin, objKeyRaw, nameRaw) {
  const objKey = validateObjKey(objKeyRaw);
  const name = validateObjName(nameRaw);
  ensureObjectExists(db, objKey);
  const oldName = currentName(db, objKey);
  const now = Date.now();
  tx(db, () => {
    db.prepare(`INSERT INTO scene_names (obj_key, name, updated_at, updated_by) VALUES (?, ?, ?, ?)
      ON CONFLICT(obj_key) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(objKey, name, now, admin.id);
    if (objKey.startsWith('custom:')) db.prepare('UPDATE custom_scenes SET name = ? WHERE id = ?').run(name, objKey.slice(7));
    db.prepare('INSERT INTO name_history (obj_key, old_name, new_name, proposal_id, decided_by, created_at) VALUES (?, ?, ?, NULL, ?, ?)')
      .run(objKey, oldName, name, admin.id, now);
  });
  audit(db, admin.id, 'set_name', objKey, { from: oldName, to: name });
  if (hub) { hub.broadcast('state', { reason: 'name_set' }); hub.toAdmins('admin', { reason: 'name' }); }
  return { ok: true };
}

function getHistory(db, objKey) {
  const k = validateObjKey(objKey);
  return db.prepare(`SELECT h.id, h.obj_key, h.old_name, h.new_name, h.proposal_id, h.created_at, u.username AS decided_by_name
    FROM name_history h LEFT JOIN users u ON u.id = h.decided_by
    WHERE h.obj_key = ? ORDER BY h.id DESC LIMIT 50`).all(k).map(r => ({ ...r }));
}

// ---------- referrals / profile / orders ----------
function getProfile(db, user) {
  const now = Date.now();
  const refs = db.prepare(`SELECT r.id, r.created_at, u.username, u.id AS referred_id,
      (SELECT o.status FROM image_orders o WHERE o.referral_id = r.id) AS order_status,
      (SELECT o.id FROM image_orders o WHERE o.referral_id = r.id) AS order_id
    FROM referrals r JOIN users u ON u.id = r.referred_id
    WHERE r.referrer_id = ? ORDER BY r.id DESC`).all(user.id);
  const orders = db.prepare(`SELECT o.id, o.title, o.note, o.method, o.status, o.admin_note, o.created_at,
      o.accepted_at, o.due_at, o.ready_at, o.updated_at, o.referral_id, o.source_mime, o.result_file
    FROM image_orders o WHERE o.user_id = ? ORDER BY o.id DESC`).all(user.id).map(o => ({
      id: o.id,
      title: o.title,
      note: o.note,
      method: o.method,
      status: o.status,
      admin_note: o.admin_note,
      created_at: o.created_at,
      accepted_at: o.accepted_at,
      due_at: o.due_at,
      ready_at: o.ready_at,
      updated_at: o.updated_at,
      has_source: true,
      has_result: !!o.result_file,
      source_url: `/api/orders/${o.id}/file?kind=source`,
      result_url: o.result_file ? `/api/orders/${o.id}/file?kind=result` : null
    }));
  const creditsUsed = db.prepare('SELECT COUNT(*) AS n FROM image_orders WHERE user_id = ?').get(user.id).n;
  const stats = {
    referrals: refs.length,
    referralsSuccess: refs.length,
    creditsAvailable: Math.max(0, refs.length - creditsUsed),
    creditsUsed,
    orders: orders.length,
    ordersReady: orders.filter(o => o.status === 'ready').length,
    ordersPending: orders.filter(o => o.status === 'pending' || o.status === 'processing').length,
    ratings: db.prepare('SELECT COUNT(*) AS n FROM ratings WHERE user_id = ?').get(user.id).n,
    saved: db.prepare('SELECT COUNT(*) AS n FROM saved WHERE user_id = ?').get(user.id).n,
    comments: db.prepare('SELECT COUNT(*) AS n FROM comments WHERE user_id = ?').get(user.id).n,
    proposals: db.prepare('SELECT COUNT(*) AS n FROM name_proposals WHERE user_id = ?').get(user.id).n
  };
  const notifications = db.prepare(`SELECT id, type, title, body, link, read_at, created_at FROM notifications
    WHERE user_id = ? ORDER BY id DESC LIMIT 100`).all(user.id).map(n => ({ ...n }));
  const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).n;
  return {
    now,
    user: { ...publicUser(user), created_at: user.created_at },
    stats,
    referrals: refs.map(r => ({ ...r })),
    referralLink: `/index.html?ref=${user.ref_code}`,
    orders,
    notifications,
    unread
  };
}

function updateProfile(db, user, token, { display_name, bio, avatar, newPass, currentPass }) {
  const dn = display_name !== undefined ? cleanText(display_name, 40) : (user.display_name || '');
  const b = bio !== undefined ? cleanText(bio, 300) : (user.bio || '');
  let av = user.avatar || '';
  if (avatar !== undefined) {
    if (avatar === '') av = '';
    else av = decodeDataUrl(avatar, 512 * 1024).dataUrl;
  }
  const changingPass = newPass !== undefined && newPass !== null && newPass !== '';
  if (changingPass) {
    const row = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(user.id);
    if (!verifyPassword(String(currentPass || ''), row.pass_hash)) fail(403, 'Joriy parol xato.');
    validatePassword(newPass);
  }
  tx(db, () => {
    db.prepare('UPDATE users SET display_name = ?, bio = ?, avatar = ? WHERE id = ?').run(dn, b, av, user.id);
    if (changingPass) {
      db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(hashPassword(newPass), user.id);
      // Invalidate every other session, keep the current one.
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, tokenHash(token));
    }
  });
}

function markNotificationsRead(db, hub, user, { id, all }) {
  const now = Date.now();
  if (all) {
    db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now, user.id);
  } else if (id) {
    db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?').run(now, Number(id), user.id);
  }
  const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).n;
  if (hub) hub.toUser(user.id, 'unread', { unread });
  return { unread };
}

// ---------- image upload helpers ----------
function decodeDataUrl(dataUrl, maxBytes = 9 * 1024 * 1024) {
  const m = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
  if (!m) fail(400, 'Faqat JPG, PNG yoki WebP rasm yuklang.');
  let mime = m[1].toLowerCase();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  const buffer = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length) fail(400, 'Rasm bo‘sh.');
  if (buffer.length > maxBytes) fail(413, 'Rasm hajmi juda katta (maksimal 8 MB).');
  const okJpeg = mime === 'image/jpeg' && buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const okPng = mime === 'image/png' && buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const okWebp = mime === 'image/webp' && buffer.length > 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!okJpeg && !okPng && !okWebp) fail(400, 'Fayl haqiqiy JPG, PNG yoki WebP rasm emas.');
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp';
  return { mime, ext, buffer, dataUrl: `data:${mime};base64,${buffer.toString('base64')}` };
}

function saveUpload(cfg, prefix, decoded) {
  const file = `${prefix}-${crypto.randomBytes(8).toString('hex')}.${decoded.ext}`;
  fs.writeFileSync(path.join(cfg.uploadsDir, file), decoded.buffer);
  return file;
}

function createOrder(db, hub, cfg, user, { title, note, method, image }) {
  const t = cleanText(title, 80);
  if ([...t].length < 2) fail(400, 'Buyurtma nomi 2–80 belgidan iborat bo‘lsin.');
  const n = cleanText(note, 500);
  const m = METHODS.includes(method) ? method : fail(400, '4 ta usuldan birini tanlang.');
  const decoded = decodeDataUrl(image, 8 * 1024 * 1024);
  const file = saveUpload(cfg, 'order-src', decoded);

  let orderId;
  try {
    orderId = tx(db, () => {
      const now = Date.now();
      const free = db.prepare(`SELECT r.id FROM referrals r
        WHERE r.referrer_id = ? AND NOT EXISTS (SELECT 1 FROM image_orders o WHERE o.referral_id = r.id)
        ORDER BY r.id ASC LIMIT 1`).get(user.id);
      if (!free) fail(403, 'Rasm buyurtma qilish imkoniyati yo‘q. Do‘stingizni referal havolangiz orqali taklif qiling.');
      const info = db.prepare(`INSERT INTO image_orders
        (user_id, referral_id, title, note, method, source_file, source_mime, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(user.id, free.id, t, n, m, file, decoded.mime, now, now);
      return Number(info.lastInsertRowid);
    });
  } catch (err) {
    try { fs.unlinkSync(path.join(cfg.uploadsDir, file)); } catch {}
    throw err;
  }

  for (const admin of db.prepare("SELECT id FROM users WHERE role = 'admin'").all()) {
    notify(db, hub, admin.id, {
      type: 'order_new',
      title: 'Yangi rasm buyurtmasi',
      body: `@${user.username}: "${t}" (${m})`,
      link: '/admin.html#orders'
    });
  }
  if (hub) hub.toAdmins('admin', { reason: 'order_new' });
  return { ok: true, orderId };
}

function adminUpdateOrder(db, hub, cfg, admin, orderIdRaw, { action, note, image }) {
  const id = Number(orderIdRaw);
  const order = db.prepare('SELECT * FROM image_orders WHERE id = ?').get(id);
  if (!order) fail(404, 'Buyurtma topilmadi.');
  const now = Date.now();
  const adminNote = note !== undefined ? cleanText(note, 500) : order.admin_note;

  if (action === 'processing') {
    if (order.status === 'ready') fail(409, 'Buyurtma allaqachon tayyor.');
    db.prepare(`UPDATE image_orders SET status = 'processing', accepted_at = COALESCE(accepted_at, ?),
      due_at = COALESCE(due_at, ?), admin_note = ?, updated_at = ? WHERE id = ?`)
      .run(now, now + cfg.orderDueMs, adminNote, now, id);
    notify(db, hub, order.user_id, {
      type: 'order_accepted',
      title: 'Rasm buyurtmangiz qabul qilindi',
      body: `"${order.title}" buyurtmasi ishga olindi. Rasm 6 soat ichida tayyor bo‘ladi.`,
      link: '/profile#orders'
    });
  } else if (action === 'ready') {
    const decoded = decodeDataUrl(image, 8 * 1024 * 1024);
    const file = saveUpload(cfg, 'order-res', decoded);
    db.prepare(`UPDATE image_orders SET status = 'ready', result_file = ?, result_mime = ?, admin_note = ?,
      accepted_at = COALESCE(accepted_at, ?), due_at = COALESCE(due_at, ?), ready_at = ?, updated_at = ? WHERE id = ?`)
      .run(file, decoded.mime, adminNote, now, now + cfg.orderDueMs, now, now, id);
    notify(db, hub, order.user_id, {
      type: 'order_ready',
      title: 'Rasmingiz tayyor!',
      body: `"${order.title}" buyurtmasi tayyor. Ko‘rish va yuklab olish uchun oching.`,
      link: '/profile#orders'
    });
  } else if (action === 'rejected') {
    db.prepare("UPDATE image_orders SET status = 'rejected', admin_note = ?, updated_at = ? WHERE id = ?")
      .run(adminNote, now, id);
    notify(db, hub, order.user_id, {
      type: 'order_rejected',
      title: 'Rasm buyurtmasi rad etildi',
      body: adminNote ? `"${order.title}": ${adminNote}` : `"${order.title}" buyurtmasi rad etildi.`,
      link: '/profile#orders'
    });
  } else {
    fail(400, 'Noto‘g‘ri amal.');
  }
  audit(db, admin.id, 'order_' + action, `order:${id}`, { note: adminNote });
  if (hub) {
    hub.toUser(order.user_id, 'order', { orderId: id, status: action === 'processing' ? 'processing' : action === 'ready' ? 'ready' : 'rejected' });
    hub.toAdmins('admin', { reason: 'order' });
  }
  return { ok: true };
}

function getOrderFile(db, cfg, user, orderIdRaw, kind) {
  const id = Number(orderIdRaw);
  const order = db.prepare('SELECT * FROM image_orders WHERE id = ?').get(id);
  if (!order) fail(404, 'Buyurtma topilmadi.');
  if (order.user_id !== user.id && user.role !== 'admin') fail(403, 'Bu faylga ruxsat yo‘q.');
  const file = kind === 'result' ? order.result_file : order.source_file;
  if (!file) fail(404, 'Fayl topilmadi.');
  const mime = kind === 'result' ? order.result_mime : order.source_mime;
  const full = path.join(cfg.uploadsDir, path.basename(file));
  if (!fs.existsSync(full)) fail(404, 'Fayl topilmadi.');
  return { full, mime: mime || 'application/octet-stream' };
}

// ---------- custom scenes (admin) ----------
function publishScene(db, hub, cfg, admin, { name, date, hue, gain, edgeSoft, seed, image, thumb }) {
  const n = cleanText(name, 60) || 'Yangi sahna';
  const id = 'c' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
  const img = decodeDataUrl(image, 9 * 1024 * 1024);
  const th = decodeDataUrl(thumb, 1.5 * 1024 * 1024);
  const imageFile = saveUpload(cfg, 'scene-' + id, img);
  const thumbFile = saveUpload(cfg, 'thumb-' + id, th);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : new Date().toISOString().slice(0, 10);
  const h = /^#[0-9a-fA-F]{6}$/.test(String(hue || '')) ? hue : '#ffb4c8';
  const g = Math.min(2.6, Math.max(1, Number(gain) || 1.55));
  const e = Math.min(2, Math.max(0.3, Number(edgeSoft) || 1));
  const s = Math.abs(Math.round(Number(seed) || 77)) % 99999 + 100;
  const now = Date.now();
  tx(db, () => {
    db.prepare(`INSERT INTO custom_scenes (id, name, date, hue, gain, edge_soft, seed, image_file, image_mime, thumb_file, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, n, d, h, g, e, s, imageFile, img.mime, thumbFile, now, admin.id);
    db.prepare(`INSERT INTO scene_names (obj_key, name, updated_at, updated_by) VALUES (?, ?, ?, ?)
      ON CONFLICT(obj_key) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run('custom:' + id, n, now, admin.id);
  });
  audit(db, admin.id, 'publish_scene', id, { name: n });
  if (hub) { hub.broadcast('state', { reason: 'scene_added', id }); hub.toAdmins('admin', { reason: 'scene' }); }
  return { ok: true, id, name: n, date: d };
}

function deleteScene(db, hub, cfg, admin, id) {
  const sceneId = String(id || '');
  const row = db.prepare('SELECT * FROM custom_scenes WHERE id = ?').get(sceneId);
  if (!row) fail(404, 'Sahna topilmadi.');
  tx(db, () => {
    db.prepare('DELETE FROM custom_scenes WHERE id = ?').run(sceneId);
    db.prepare('DELETE FROM scene_names WHERE obj_key = ?').run('custom:' + sceneId);
  });
  for (const f of [row.image_file, row.thumb_file]) { try { fs.unlinkSync(path.join(cfg.uploadsDir, path.basename(f))); } catch {} }
  audit(db, admin.id, 'delete_scene', sceneId, { name: row.name });
  if (hub) { hub.broadcast('state', { reason: 'scene_deleted', id: sceneId }); hub.toAdmins('admin', { reason: 'scene' }); }
  return { ok: true };
}

function getScene(db, id) {
  const row = db.prepare('SELECT * FROM custom_scenes WHERE id = ?').get(String(id || ''));
  if (!row) return null;
  const nameOverride = currentName(db, 'custom:' + row.id);
  return {
    id: row.id,
    name: nameOverride || row.name,
    date: row.date,
    hue: row.hue,
    gain: row.gain,
    edgeSoft: row.edge_soft,
    seed: row.seed,
    created: row.created_at,
    imageUrl: `/api/scene-image/${encodeURIComponent(row.id)}`,
    thumbUrl: `/api/scene-thumb/${encodeURIComponent(row.id)}`
  };
}

function getSceneFile(db, cfg, id, kind) {
  const row = db.prepare('SELECT * FROM custom_scenes WHERE id = ?').get(String(id || ''));
  if (!row) fail(404, 'Sahna topilmadi.');
  const file = kind === 'thumb' ? row.thumb_file : row.image_file;
  const mime = kind === 'thumb' ? (file.endsWith('.png') ? 'image/png' : file.endsWith('.webp') ? 'image/webp' : 'image/jpeg') : row.image_mime;
  const full = path.join(cfg.uploadsDir, path.basename(file));
  if (!fs.existsSync(full)) fail(404, 'Fayl topilmadi.');
  return { full, mime };
}

// ---------- admin overview ----------
function adminOverview(db, cfg) {
  const now = Date.now();
  const users = db.prepare(`SELECT u.id, u.username, u.role, u.display_name, u.created_at,
      (SELECT COUNT(*) FROM referrals r WHERE r.referrer_id = u.id) AS referrals,
      (SELECT COUNT(*) FROM image_orders o WHERE o.user_id = u.id) AS orders,
      (SELECT COUNT(*) FROM ratings rt WHERE rt.user_id = u.id) AS ratings,
      (SELECT COUNT(*) FROM comments c WHERE c.user_id = u.id) AS comments
    FROM users u ORDER BY u.id ASC`).all().map(u => ({ ...u }));

  const count = sql => db.prepare(sql).get().n;
  const stats = {
    users: count('SELECT COUNT(*) AS n FROM users'),
    admins: count("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'"),
    ratings: count('SELECT COUNT(*) AS n FROM ratings'),
    comments: count('SELECT COUNT(*) AS n FROM comments'),
    referrals: count('SELECT COUNT(*) AS n FROM referrals'),
    orders: count('SELECT COUNT(*) AS n FROM image_orders'),
    ordersPending: count("SELECT COUNT(*) AS n FROM image_orders WHERE status = 'pending'"),
    ordersProcessing: count("SELECT COUNT(*) AS n FROM image_orders WHERE status = 'processing'"),
    ordersReady: count("SELECT COUNT(*) AS n FROM image_orders WHERE status = 'ready'"),
    ordersRejected: count("SELECT COUNT(*) AS n FROM image_orders WHERE status = 'rejected'"),
    proposals: count('SELECT COUNT(*) AS n FROM name_proposals'),
    votes: count('SELECT COUNT(*) AS n FROM name_votes'),
    scenes: count('SELECT COUNT(*) AS n FROM custom_scenes'),
    openRounds: count("SELECT COUNT(*) AS n FROM rename_rounds WHERE status = 'open'"),
    tiedRounds: count("SELECT COUNT(*) AS n FROM rename_rounds WHERE status = 'tied'")
  };

  const ratings = db.prepare(`SELECT r.scene, COUNT(*) AS count, AVG(r.stars) AS avg,
      (SELECT COUNT(*) FROM ratings r2 WHERE r2.scene = r.scene AND r2.stars = 1) AS s1,
      (SELECT COUNT(*) FROM ratings r2 WHERE r2.scene = r.scene AND r2.stars = 2) AS s2,
      (SELECT COUNT(*) FROM ratings r2 WHERE r2.scene = r.scene AND r2.stars = 3) AS s3,
      (SELECT COUNT(*) FROM ratings r2 WHERE r2.scene = r.scene AND r2.stars = 4) AS s4,
      (SELECT COUNT(*) FROM ratings r2 WHERE r2.scene = r.scene AND r2.stars = 5) AS s5
    FROM ratings r GROUP BY r.scene ORDER BY count DESC`).all().map(r => ({ ...r }));

  const ratingRows = db.prepare(`SELECT r.user_id, u.username, r.scene, r.stars, r.updated_at
    FROM ratings r JOIN users u ON u.id = r.user_id ORDER BY r.updated_at DESC LIMIT 300`).all().map(r => ({ ...r }));

  const orders = db.prepare(`SELECT o.id, o.user_id, u.username, o.title, o.note, o.method, o.status, o.admin_note,
      o.created_at, o.accepted_at, o.due_at, o.ready_at, o.updated_at, o.referral_id,
      CASE WHEN o.result_file IS NOT NULL THEN 1 ELSE 0 END AS has_result
    FROM image_orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 300`).all().map(o => ({
    ...o,
    source_url: `/api/orders/${o.id}/file?kind=source`,
    result_url: o.has_result ? `/api/orders/${o.id}/file?kind=result` : null
  }));

  const referrals = db.prepare(`SELECT r.id, r.created_at, u1.username AS referrer, u2.username AS referred,
      u1.id AS referrer_id, u2.id AS referred_id,
      (SELECT o.status FROM image_orders o WHERE o.referral_id = r.id) AS order_status,
      (SELECT o.id FROM image_orders o WHERE o.referral_id = r.id) AS order_id
    FROM referrals r JOIN users u1 ON u1.id = r.referrer_id JOIN users u2 ON u2.id = r.referred_id
    ORDER BY r.id DESC LIMIT 300`).all().map(r => ({ ...r }));

  const names = db.prepare('SELECT obj_key, name, updated_at FROM scene_names ORDER BY obj_key').all().map(r => ({ ...r }));
  const history = db.prepare(`SELECT h.id, h.obj_key, h.old_name, h.new_name, h.proposal_id, h.created_at, u.username AS decided_by_name
    FROM name_history h LEFT JOIN users u ON u.id = h.decided_by ORDER BY h.id DESC LIMIT 100`).all().map(r => ({ ...r }));
  const auditLog = db.prepare(`SELECT a.id, a.action, a.target, a.details, a.created_at, u.username AS actor
    FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 150`).all().map(r => ({ ...r }));
  const notifications = db.prepare(`SELECT n.id, n.user_id, u.username, n.type, n.title, n.body, n.link, n.read_at, n.created_at
    FROM notifications n JOIN users u ON u.id = n.user_id ORDER BY n.id DESC LIMIT 100`).all().map(r => ({ ...r }));

  return {
    now, stats, users, ratings, ratingRows, orders, referrals, names, history,
    rounds: getRounds(db, null, true),
    customScenes: getCustomScenes(db),
    audit: auditLog,
    notifications
  };
}

function adminSetRole(db, hub, admin, userIdRaw, role) {
  const uid = Number(userIdRaw);
  if (!['user', 'admin'].includes(role)) fail(400, 'Noto‘g‘ri rol.');
  if (uid === admin.id && role !== 'admin') fail(400, 'O‘zingizdan admin huquqini olib tashlay olmaysiz.');
  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(uid);
  if (!target) fail(404, 'Foydalanuvchi topilmadi.');
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, uid);
  audit(db, admin.id, 'set_role', `user:${uid}`, { username: target.username, role });
  if (hub) { hub.toUser(uid, 'role', { role }); hub.toAdmins('admin', { reason: 'user' }); }
  return { ok: true };
}

function adminDeleteRating(db, hub, admin, userIdRaw, sceneRaw) {
  const uid = Number(userIdRaw);
  const scene = validateScene(sceneRaw);
  const info = db.prepare('DELETE FROM ratings WHERE user_id = ? AND scene = ?').run(uid, scene);
  if (!info.changes) fail(404, 'Baho topilmadi.');
  audit(db, admin.id, 'delete_rating', `user:${uid}`, { scene });
  const agg = db.prepare('SELECT COUNT(*) AS count, AVG(stars) AS avg FROM ratings WHERE scene = ?').get(scene);
  if (hub) {
    hub.broadcast('rating', { scene, count: agg.count, avg: agg.avg || 0 });
    hub.toAdmins('admin', { reason: 'rating' });
  }
  return { ok: true };
}

function adminBroadcast(db, hub, admin, { title, body, link }) {
  const t = cleanText(title, 80);
  const b = cleanText(body, 300);
  if ([...t].length < 2) fail(400, 'Xabar sarlavhasi 2–80 belgidan iborat bo‘lsin.');
  const l = String(link || '').startsWith('/') ? String(link).slice(0, 120) : '';
  const users = db.prepare('SELECT id FROM users').all();
  tx(db, () => {
    for (const u of users) notify(db, hub, u.id, { type: 'admin', title: t, body: b, link: l });
  });
  audit(db, admin.id, 'broadcast', 'all', { title: t });
  if (hub) hub.toAdmins('admin', { reason: 'broadcast' });
  return { ok: true, sent: users.length };
}

module.exports = {
  HttpError, fail, cleanText, validateUsername, validatePassword, validateScene, validateObjKey, validateObjName,
  hashPassword, verifyPassword, tokenHash, createSession, getUserByToken, destroySession, publicUser, ensureAdmin,
  notify, audit, currentName, getRounds, buildState, getCustomScenes,
  registerUser, loginUser, importLocalData, rateScene, toggleSaved, listComments, postComment, deleteComment,
  proposeName, voteName, finalizeDueRounds, resolveTiedRound, adminSetName, getHistory,
  getProfile, updateProfile, markNotificationsRead, createOrder, adminUpdateOrder, getOrderFile,
  publishScene, deleteScene, getScene, getSceneFile, adminOverview, adminSetRole, adminDeleteRating, adminBroadcast,
  decodeDataUrl, METHODS
};
