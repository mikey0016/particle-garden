'use strict';
// Usage: node scripts/set-admin.js <username> <password> [dataDir]
// Creates or updates an admin account directly in the database.
const path = require('node:path');
const { openDb } = require('../lib/db');
const { ensureAdmin } = require('../lib/logic');

const [username, password, dataDirArg] = process.argv.slice(2);
if (!username || !password) {
  console.error('Ishlatish: node scripts/set-admin.js <username> <password> [dataDir]');
  process.exit(1);
}
const dataDir = dataDirArg ? path.resolve(dataDirArg) : path.join(__dirname, '..', 'data');
const db = openDb(dataDir);
try {
  const id = ensureAdmin(db, username, password);
  console.log(`Admin tayyor: @${username} (id=${id})`);
} catch (e) {
  console.error('Xato:', e.message);
  process.exitCode = 1;
} finally {
  db.close();
}
