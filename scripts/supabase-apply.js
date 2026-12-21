'use strict';
/**
 * Apply supabase/*.sql files to the hosted Supabase project through the
 * Management API. Usage:
 *   SUPABASE_ACCESS_TOKEN=sbp_... SUPABASE_REF=xxxx node scripts/supabase-apply.js [file.sql ...]
 * Reads .env.local from the project root when present (never commit it).
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] == null) process.env[m[1]] = m[2];
  }
}
loadEnvFile(path.join(ROOT, '.env.local'));

const token = process.env.SUPABASE_ACCESS_TOKEN;
const ref = process.env.SUPABASE_REF || process.env.REF;
if (!token || !ref) {
  console.error('SUPABASE_ACCESS_TOKEN va SUPABASE_REF kerak.');
  process.exit(1);
}

async function runSql(query) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query })
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) {
    const msg = data && typeof data === 'object' ? (data.message || JSON.stringify(data)) : String(data);
    throw new Error(`HTTP ${res.status}: ${msg}`);
  }
  return data;
}

(async () => {
  const dir = path.join(ROOT, 'supabase');
  let files = process.argv.slice(2);
  if (!files.length) files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    const full = path.isAbsolute(f) ? f : (fs.existsSync(f) ? path.resolve(f) : path.join(dir, f));
    const sql = fs.readFileSync(full, 'utf8');
    try {
      await runSql(sql);
      console.log('OK', path.basename(full));
    } catch (e) {
      console.error('FAIL', path.basename(full), '-', e.message);
      process.exit(1);
    }
  }
})();
