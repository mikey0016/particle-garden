'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const DEFAULT_NAMES = require('./default-names');

const SCHEMA_VERSION = 1;

function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'garden.db'));
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA foreign_keys=ON');
  db.exec('PRAGMA busy_timeout=5000');
  migrate(db);
  return db;
}

function migrate(db) {
  const version = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pass_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
      display_name TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      ref_code TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS ratings (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scene TEXT NOT NULL,
      stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, scene)
    );
    CREATE INDEX IF NOT EXISTS idx_ratings_scene ON ratings(scene);
    CREATE TABLE IF NOT EXISTS saved (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scene TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, scene)
    );
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scene TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comments_scene ON comments(scene, id);
    CREATE TABLE IF NOT EXISTS scene_names (
      obj_key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE TABLE IF NOT EXISTS rename_rounds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      obj_key TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','tied','closed')),
      winner_proposal_id INTEGER,
      resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_rounds_obj ON rename_rounds(obj_key, status);
    CREATE INDEX IF NOT EXISTS idx_rounds_status ON rename_rounds(status, ends_at);
    CREATE TABLE IF NOT EXISTS name_proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      round_id INTEGER NOT NULL REFERENCES rename_rounds(id) ON DELETE CASCADE,
      obj_key TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_proposals_round ON name_proposals(round_id);
    CREATE TABLE IF NOT EXISTS name_votes (
      round_id INTEGER NOT NULL REFERENCES rename_rounds(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      proposal_id INTEGER NOT NULL REFERENCES name_proposals(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (round_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_votes_proposal ON name_votes(proposal_id);
    CREATE TABLE IF NOT EXISTS name_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      obj_key TEXT NOT NULL,
      old_name TEXT,
      new_name TEXT NOT NULL,
      proposal_id INTEGER,
      decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_history_obj ON name_history(obj_key, id);
    CREATE TABLE IF NOT EXISTS referrals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      referrer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      referred_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_id);
    CREATE TABLE IF NOT EXISTS image_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      referral_id INTEGER NOT NULL UNIQUE REFERENCES referrals(id) ON DELETE RESTRICT,
      title TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      method TEXT NOT NULL CHECK (method IN ('particles','classic','ascii','3d')),
      source_file TEXT NOT NULL,
      source_mime TEXT NOT NULL,
      result_file TEXT,
      result_mime TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','rejected')),
      admin_note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      accepted_at INTEGER,
      due_at INTEGER,
      ready_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_orders_user ON image_orders(user_id, id);
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      link TEXT NOT NULL DEFAULT '',
      read_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read_at, id);
    CREATE TABLE IF NOT EXISTS custom_scenes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      date TEXT NOT NULL DEFAULT '',
      hue TEXT NOT NULL DEFAULT '#ffb4c8',
      gain REAL NOT NULL DEFAULT 1.55,
      edge_soft REAL NOT NULL DEFAULT 1.0,
      seed INTEGER NOT NULL DEFAULT 77,
      image_file TEXT NOT NULL,
      image_mime TEXT NOT NULL DEFAULT 'image/jpeg',
      thumb_file TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(id);
  `);

  // Seed current names for all built-in objects once (never overwrite later renames).
  const ins = db.prepare('INSERT OR IGNORE INTO scene_names (obj_key, name, updated_at, updated_by) VALUES (?, ?, ?, NULL)');
  const now = Date.now();
  DEFAULT_NAMES.forEach((name, i) => ins.run('builtin:' + (i + 1), name, now));

  if (version < SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

// Atomic transaction helper. node:sqlite is synchronous, so BEGIN IMMEDIATE +
// single-process execution prevents lost updates on concurrent requests.
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

module.exports = { openDb, migrate, tx };
