'use strict';
// Usage: node scripts/backup.js [backupDir] [dataDir]
// Creates a consistent SQLite backup with VACUUM INTO.
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../lib/db');

const ROOT = path.join(__dirname, '..');
const backupDir = path.resolve(process.argv[2] || path.join(ROOT, 'backups'));
const dataDir = path.resolve(process.argv[3] || process.env.GARDEN_DATA || path.join(ROOT, 'data'));
fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const target = path.join(backupDir, `garden-${stamp}.db`);
const db = openDb(dataDir);
try {
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  console.log('Zaxira nusxa yaratildi:', target);
} finally {
  db.close();
}
