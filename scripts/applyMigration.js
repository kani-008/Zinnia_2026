/**
 * Apply a .sql migration directly to the Supabase Postgres database.
 *
 * Usage:
 *   node scripts/applyMigration.js supabase/migrations/009_admin_views.sql
 *   node scripts/applyMigration.js <file.sql> "postgresql://..."
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function projectRef() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) {
    console.error('No .env found at the repo root.');
    process.exit(1);
  }
  const text = fs.readFileSync(envPath, 'utf8');
  const m = /^(?:VITE_)?SUPABASE_URL=https:\/\/([a-z0-9]+)\.supabase\.co/m.exec(text);
  if (!m) {
    console.error('Could not read SUPABASE_URL from .env');
    process.exit(1);
  }
  return m[1];
}

function candidates(ref, password) {
  const pw = encodeURIComponent(password);
  const out = [['direct', `postgresql://postgres:${pw}@db.${ref}.supabase.co:5432/postgres`]];
  for (const region of ['ap-south-1', 'us-east-1', 'ap-southeast-1', 'eu-central-1']) {
    out.push([
      `pooler ${region}`,
      `postgresql://postgres.${ref}:${pw}@aws-0-${region}.pooler.supabase.com:5432/postgres`,
    ]);
  }
  return out;
}

async function promptPassword(promptText) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(promptText)).trim();
  } finally {
    rl.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.error('Usage: node scripts/applyMigration.js <file.sql> [dsn]');
    process.exit(1);
  }

  let filePath = args[0];
  if (!path.isAbsolute(filePath)) filePath = path.join(ROOT, filePath);
  if (!fs.existsSync(filePath)) {
    console.error(`No such file: ${filePath}`);
    process.exit(1);
  }

  const sql = fs.readFileSync(filePath, 'utf8');
  console.log(`Applying ${path.basename(filePath)} (${sql.split(/\r?\n/).length} lines)\n`);

  const explicitDsn = args[1] || '';
  let tries;
  if (explicitDsn) {
    tries = [['provided', explicitDsn]];
  } else {
    const pw = process.env.SUPABASE_DB_PASSWORD || (await promptPassword('Supabase database password: '));
    if (!pw) {
      console.error('No password given.');
      process.exit(1);
    }
    tries = candidates(projectRef(), pw);
  }

  let client = null;
  for (const [label, dsn] of tries) {
    const candidateClient = new Client({ connectionString: dsn, connectionTimeoutMillis: 12000 });
    try {
      await candidateClient.connect();
      client = candidateClient;
      console.log(`connected via ${label}\n`);
      break;
    } catch (e) {
      const first = String(e?.message || e).trim().split(/\r?\n/)[0];
      if (first.toLowerCase().includes('password authentication failed')) {
        console.error('Password rejected. Check Project Settings -> Database -> Database password.');
        process.exit(1);
      }
      console.log(`  ${label}: ${first.slice(0, 90)}`);
    }
  }

  if (!client) {
    console.error(
      '\nCould not reach the database on any host.\n' +
        "Copy the 'Session pooler' connection string from\n" +
        '  Dashboard -> Project Settings -> Database -> Connection string\n' +
        'and pass it as the second argument.'
    );
    process.exit(1);
  }

  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    console.log('APPLIED - committed.\n');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.log('FAILED - nothing was applied, the database is unchanged.\n');
    console.log(String(e?.message || e).trim().slice(0, 1500));
    await client.end();
    process.exit(1);
  }

  try {
    const viewsRes = await client.query(
      "SELECT table_name FROM information_schema.views WHERE table_schema = 'zin26' ORDER BY table_name"
    );
    const fnRes = await client.query(
      "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'zin26' ORDER BY p.proname"
    );
    const views = viewsRes.rows.map((r) => r.table_name);
    const fns = [...new Set(fnRes.rows.map((r) => r.proname))].sort();
    console.log('zin26 views:    ', views.join(', ') || '(none)');
    console.log('zin26 functions:', fns.join(', ') || '(none)');
  } catch (e) {
    console.log(`(verification query failed: ${e?.message || e})`);
  } finally {
    await client.end();
  }

  console.log('\nReload /admin - no server restart needed.');
}

main();
