/**
 * Rotate every seeded admin password.
 *
 * Usage:
 *   node scripts/genAdminHashes.js
 */

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

const ACCOUNTS = [
  'superadmin',
  'treasurer',
  'gate1',
  'gate2',
  'food1',
  'food2',
  'debugging1',
  'debugging2',
  'signal1',
  'signal2',
  'sql1',
  'sql2',
  'gadget1',
  'gadget2',
  'paper1',
  'paper2',
  'borderland1',
  'borderland2',
  'strike1',
  'strike2',
  'plottwist1',
  'plottwist2',
  'film1',
  'film2',
];

const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function main() {
  console.log('-- Zinnia 2026 admin credential rotation');
  console.log('-- Copy the SQL into the Supabase SQL editor, then destroy this output.\n');
  for (const user of ACCOUNTS) {
    let pw = '';
    for (let i = 0; i < 16; i += 1) {
      pw += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
    }
    const h = bcrypt.hashSync(pw, 12);
    console.log(`-- ${user}: ${pw}`);
    console.log(`UPDATE admin_users SET password_hash = '${h}' WHERE username = '${user}';`);
  }
  console.log('\n-- Then: ADMIN_DISABLE_SEED_FALLBACK=true in the backend environment.');
}

main();
