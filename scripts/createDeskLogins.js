/**
 * Create (or reset) on-spot desk logins.
 *
 * Usage:
 *   node scripts/createDeskLogins.js onspot3 onspot4
 *   node scripts/createDeskLogins.js
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOGINS = [
  ['onspot1', 'On-spot Desk 1'],
  ['onspot2', 'On-spot Desk 2'],
  ['onspot3', 'On-spot Desk 3'],
  ['onspot4', 'On-spot Desk 4'],
];

const MIGRATION = path.resolve(__dirname, '..', 'supabase', 'migrations', '018_spot_desk_role.sql');
const SQL_FILE = path.join(os.tmpdir(), 'zinnia_desk_logins.sql');

async function ask(rl, username) {
  while (true) {
    const first = (await rl.question(`Password for ${username}: `)).trim();
    if (first.length < 8) {
      console.log('  At least 8 characters, please.');
      continue;
    }
    const second = (await rl.question(`Again, for ${username}: `)).trim();
    if (second !== first) {
      console.log('  They did not match - try again.');
      continue;
    }
    return first;
  }
}

function migrationSql() {
  const text = fs.readFileSync(MIGRATION, 'utf8');
  const start = text.indexOf('DO $$');
  const end = text.indexOf('END $$;') + 'END $$;'.length;
  return text.slice(start, end);
}

function chosen(args) {
  const known = Object.fromEntries(LOGINS);
  const wanted = args
    .map((a) => a.trim().toLowerCase())
    .filter((a) => a && !a.startsWith('--'));
  const unknown = wanted.filter((w) => !(w in known));
  if (unknown.length > 0) {
    console.error(`Unknown login(s): ${unknown.join(', ')}. Known: ${Object.keys(known).join(', ')}`);
    process.exit(1);
  }
  return LOGINS.filter(([u]) => wanted.length === 0 || wanted.includes(u));
}

function buildSql(rows) {
  const values = rows
    .map(
      ([username, digest, name]) =>
        `    ('${username}',\n     '${digest}',\n     '${name}', 'SPOT_DESK', true)`
    )
    .join(',\n');
  const names = rows.map(([u]) => `'${u}'`).join(', ');
  return [
    '-- Zinnia 2026: on-spot desk logins. Run all of this in the Supabase',
    '-- SQL editor. One transaction: if anything fails, nothing changes.',
    'BEGIN;',
    '',
    '-- 1. allow the SPOT_DESK role (migration 018)',
    migrationSql(),
    '',
    '-- 2. the desk logins (created, or password and role reset)',
    'INSERT INTO public.admin_users',
    '    (username, password_hash, name, role, is_active)',
    'VALUES',
    values,
    'ON CONFLICT (username) DO UPDATE',
    '   SET password_hash = EXCLUDED.password_hash,',
    '       name          = EXCLUDED.name,',
    '       role          = EXCLUDED.role,',
    '       is_active     = true;',
    '',
    'COMMIT;',
    '',
    `-- 3. check: expect ${rows.length} row(s), role SPOT_DESK, is_active true`,
    'SELECT username, role, is_active FROM public.admin_users',
    ` WHERE username IN (${names})`,
    ' ORDER BY username;',
    '',
  ].join('\n');
}

function toClipboard(text) {
  const data = Buffer.from(text, 'ascii');
  for (const [cmd, args] of [
    ['clip', []],
    ['pbcopy', []],
    ['xclip', ['-selection', 'clipboard']],
  ]) {
    try {
      const res = spawnSync(cmd, args, { input: data });
      if (res.status === 0) return true;
    } catch {
      continue;
    }
  }
  return false;
}

async function main() {
  const args = process.argv.slice(2);
  const logins = chosen(args);
  console.log(`Setting passwords for: ${logins.map(([u]) => u).join(', ')}`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const rows = [];
  try {
    for (const [username, name] of logins) {
      const password = await ask(rl, username);
      const digest = bcrypt.hashSync(password, 12);
      rows.push([username, digest, name]);
    }
  } finally {
    rl.close();
  }

  const sql = buildSql(rows);
  fs.writeFileSync(SQL_FILE, sql, 'utf8');
  const copied = toClipboard(sql);

  console.log();
  if (copied) {
    console.log('The SQL is on your clipboard. In Supabase: SQL Editor -> New query ->');
    console.log('paste (Ctrl+V) -> Run.');
  } else {
    console.log('Could not reach the clipboard - open the file below and copy all of it.');
  }
  console.log(`Also saved to: ${SQL_FILE}`);
  console.log('Do not copy the SQL out of this terminal: it wraps long lines.');
  if (args.includes('--print')) {
    console.log(`\n${sql}`);
  }
}

main();
