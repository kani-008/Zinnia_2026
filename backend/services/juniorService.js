/**
 * Zinnia 2026 — first-year juniors and their lunch passes (super admin only).
 */

import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import * as db from './zin26Db.js';
import { Zin26Error } from './zin26Db.js';
import { logAction } from './auditService.js';
import { sendJuniorInviteEmail } from './emailService.js';

export const JUNIOR_PREFIX = 'ZIN26-J';
export const JUNIOR_ID_RE = /^ZIN26-J(\d{3,})$/;

export const MAX_UPLOAD_BYTES = 1024 * 1024;
export const MAX_ROWS = 300;
export const MAX_SHEET_LINES = 5000;
export const MAX_SHEET_COLS = 26;

export const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

const _HEADERS = {
  name: new Set(['name', 'full name', 'fullname', 'student name', 'junior name']),
  email: new Set(['email', 'e-mail', 'mail', 'email id', 'emailid', 'email address', 'mail id']),
  food: new Set([
    'food',
    'food preference',
    'food_preference',
    'foodpreference',
    'preference',
    'veg/non-veg',
    'veg / non-veg',
    'veg or non-veg',
    'food type',
  ]),
};

const _HEADER_WORDS = { name: ['name'], email: ['mail'], food: ['food', 'veg'] };
const _VEG = new Set(['veg', 'v', 'vegetarian', 'veg.']);
const _NON_VEG = new Set([
  'non-veg',
  'non veg',
  'nonveg',
  'non_veg',
  'nv',
  'non-vegetarian',
  'non vegetarian',
  'nonvegetarian',
]);

const _juniorOverrides = {};

export function __setJuniorOverrides(overrides = {}) {
  Object.assign(_juniorOverrides, overrides);
}

export function __resetJuniorOverrides() {
  for (const k of Object.keys(_juniorOverrides)) {
    delete _juniorOverrides[k];
  }
}

export function _table_from_upload(filename, data) {
  return (_juniorOverrides._table_from_upload || tableFromUpload)(filename, data);
}

export function _fail(code, message, extra = {}) {
  return { success: false, error_code: code, message, ...extra };
}

function nowIso() {
  return new Date().toISOString();
}

function normHeader(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function columnsFor(heads) {
  const cols = {};
  for (const [key, names] of Object.entries(_HEADERS)) {
    const idx = heads.findIndex((h) => names.has(h));
    cols[key] = idx === -1 ? null : idx;
  }
  const taken = new Set(Object.values(cols).filter((i) => i !== null));
  for (const [key, words] of Object.entries(_HEADER_WORDS)) {
    if (cols[key] !== null) continue;
    const found = heads.findIndex(
      (h, i) => !taken.has(i) && words.some((w) => h.includes(w))
    );
    if (found !== -1) {
      cols[key] = found;
      taken.add(found);
    }
  }
  return cols;
}

function parseFood(value) {
  const v = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (_VEG.has(v)) return 'VEG';
  if (_NON_VEG.has(v)) return 'NON_VEG';
  return null;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row.slice(0, MAX_SHEET_COLS));
      if (rows.length >= MAX_SHEET_LINES) {
        throw new Error(`The sheet has more than ${MAX_ROWS} rows - check it is the juniors' list.`);
      }
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row.slice(0, MAX_SHEET_COLS));
      if (rows.length >= MAX_SHEET_LINES) {
        throw new Error(`The sheet has more than ${MAX_ROWS} rows - check it is the juniors' list.`);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row.slice(0, MAX_SHEET_COLS));
    if (rows.length > MAX_SHEET_LINES) {
      throw new Error(`The sheet has more than ${MAX_ROWS} rows - check it is the juniors' list.`);
    }
  }
  return rows;
}

function excelCellText(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined) return String(val.result);
    if ('text' in val && val.text !== undefined) return String(val.text);
    if (Array.isArray(val.richText)) return val.richText.map((r) => r.text || '').join('');
  }
  return String(val);
}

async function tableFromUpload(filename, data) {
  const name = (filename || '').toLowerCase();
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);

  if (name.endsWith('.xlsx')) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.worksheets[0];
    if (!ws) return [];
    const table = [];
    const rowLimit = Math.min(ws.rowCount || 0, MAX_SHEET_LINES);
    for (let r = 1; r <= rowLimit; r += 1) {
      const rowObj = ws.getRow(r);
      const rowArr = [];
      const colLimit = Math.min(rowObj.cellCount || 0, MAX_SHEET_COLS);
      for (let c = 1; c <= colLimit; c += 1) {
        rowArr.push(excelCellText(rowObj.getCell(c).value));
      }
      table.push(rowArr);
    }
    if ((ws.rowCount || 0) > MAX_SHEET_LINES) {
      throw new Error(`The sheet has more than ${MAX_ROWS} rows - check it is the juniors' list.`);
    }
    return table;
  }

  if (name.endsWith('.csv')) {
    let text = buf.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return parseCsv(text);
  }

  throw new Error('Upload the sheet as .xlsx or .csv.');
}

export async function readSheet(filename, data) {
  if (!data || data.length === 0) return [[], 'The file is empty.'];
  if (data.length > MAX_UPLOAD_BYTES) {
    return [[], 'The file is over 1 MB - upload just the sheet with name, email and food.'];
  }

  let table;
  try {
    table = await _table_from_upload(filename, data);
  } catch (e) {
    if (e?.message?.includes('more than') || e?.message?.includes('Upload the sheet')) {
      return [[], e.message];
    }
    return [[], 'The file could not be read. Save it as .xlsx or .csv and try again.'];
  }

  const start = table.findIndex((r) => r.some((c) => String(c ?? '').trim()));
  if (start === -1) return [[], 'The sheet has no rows.'];

  const heads = table[start].map(normHeader);
  const cols = columnsFor(heads);
  const missing = Object.entries(cols)
    .filter(([, idx]) => idx === null)
    .map(([k]) => k.charAt(0).toUpperCase() + k.slice(1));
  if (missing.length > 0) {
    return [
      [],
      `The first row must be the headings Name, Email and Food. Missing: ${missing.join(', ')}.`,
    ];
  }

  const cell = (r, key) => {
    const i = cols[key];
    const raw = i !== null && i < r.length && r[i] !== null && r[i] !== undefined ? r[i] : '';
    return String(raw).replace(/\s+/g, ' ').trim();
  };

  const rows = [];
  const seen = {};
  for (let idx = start + 1; idx < table.length; idx += 1) {
    const r = table[idx];
    const sheetRowNum = idx + 1;
    if (!r.some((c) => String(c ?? '').trim())) continue;

    const name = cell(r, 'name');
    const email = cell(r, 'email').toLowerCase();
    const foodRaw = cell(r, 'food');
    const food = parseFood(foodRaw);

    let problem = '';
    if (!name) {
      problem = 'Name is missing.';
    } else if (!EMAIL_RE.test(email)) {
      problem = email ? 'This email does not look right.' : 'Email is missing.';
    } else if (food === null) {
      problem = foodRaw
        ? `Food must be Veg or Non-veg (it says '${foodRaw}').`
        : 'Food is missing.';
    } else if (email in seen) {
      problem = `Same email as row ${seen[email]}.`;
    }

    if (!problem) seen[email] = sheetRowNum;
    rows.push({
      row: sheetRowNum,
      name,
      email,
      food_preference: food || '',
      problem,
    });
    if (rows.length > MAX_ROWS) {
      return [[], `The sheet has more than ${MAX_ROWS} rows - check it is the juniors' list.`];
    }
  }

  if (rows.length === 0) {
    return [[], 'The sheet has headings but no juniors under them.'];
  }
  return [rows, ''];
}

async function knownEmails(emails) {
  if (!emails || emails.length === 0) return [{}, {}];
  const inList = emails
    .map((e) => db.enc(`"${e.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`))
    .join(',');
  const [jRows, pRows] = await Promise.all([
    db.select('juniors', `select=junior_id,email&email=in.(${inList})`),
    db.select('participants', `select=user_id,email&email=in.(${inList})`),
  ]);
  return [
    Object.fromEntries(jRows.map((r) => [r.email, r.junior_id])),
    Object.fromEntries(pRows.map((r) => [r.email, r.user_id])),
  ];
}

export async function preview(filename, data) {
  const [rows, why] = await readSheet(filename, data);
  if (why) return _fail('BAD_SHEET', why);

  const [juniors, participants] = await knownEmails(
    rows.filter((r) => !r.problem).map((r) => r.email)
  );
  for (const r of rows) {
    if (r.problem) continue;
    if (r.email in juniors) {
      r.problem = `Already on the list as ${juniors[r.email]}.`;
    } else if (r.email in participants) {
      r.problem = `Already registered for Zinnia as ${participants[r.email]} - their pass covers lunch.`;
    }
  }
  const ready = rows.filter((r) => !r.problem);
  return { success: true, rows, ready: ready.length, skipped: rows.length - ready.length };
}

async function randomCodes(count) {
  const takenRows = await db.select('juniors', 'select=junior_id');
  const taken = new Set(takenRows.map((r) => String(r.junior_id || '')));
  const free = [];
  for (let n = 1; n < 1000; n += 1) {
    const code = `${JUNIOR_PREFIX}${String(n).padStart(3, '0')}`;
    if (!taken.has(code)) free.push(code);
  }
  if (free.length < count) return null;

  // Fisher-Yates sample using crypto.randomInt
  for (let i = 0; i < count; i += 1) {
    const j = i + crypto.randomInt(0, free.length - i);
    [free[i], free[j]] = [free[j], free[i]];
  }
  return free.slice(0, count);
}

export async function add(rows, admin) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return _fail('VALIDATION_ERROR', 'Nothing to add.');
  }
  if (rows.length > MAX_ROWS) {
    return _fail('VALIDATION_ERROR', `At most ${MAX_ROWS} juniors at a time.`);
  }

  const clean = [];
  const seen = new Set();
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const name = String(r.name || '')
      .replace(/\s+/g, ' ')
      .trim();
    const email = String(r.email || '').trim().toLowerCase();
    const food = parseFood(r.food_preference);
    if (name && EMAIL_RE.test(email) && food && !seen.has(email)) {
      seen.add(email);
      clean.push({ name: name.slice(0, 120), email, food_preference: food });
    }
  }

  if (clean.length === 0) {
    return _fail('VALIDATION_ERROR', 'None of the rows can be added - check the preview.');
  }

  const [juniors, participants] = await knownEmails(clean.map((c) => c.email));
  let fresh = clean.filter((c) => !(c.email in juniors) && !(c.email in participants));
  let skipped = clean.length - fresh.length;
  if (fresh.length === 0) {
    return {
      success: true,
      added: [],
      skipped,
      message: 'Everyone in the sheet is already on the list.',
    };
  }

  let added = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const codes = await randomCodes(fresh.length);
    if (codes === null) {
      return _fail(
        'VALIDATION_ERROR',
        `Not enough ZIN26-J codes left for ${fresh.length} more juniors.`
      );
    }
    const batch = fresh.map((c, idx) => ({ ...c, junior_id: codes[idx] }));
    try {
      added = await db.insert('juniors', batch);
      break;
    } catch (e) {
      if (!(e instanceof Zin26Error) || e.code !== 'DUPLICATE') throw e;
      const [nowKnown] = await knownEmails(fresh.map((c) => c.email));
      const still = fresh.filter((c) => !(c.email in nowKnown));
      if (still.length === 0) {
        return { success: true, added: [], skipped: clean.length, message: 'Already on the list.' };
      }
      if (still.length === fresh.length && String(e.message).toLowerCase().includes('email')) {
        return _fail(
          'VALIDATION_ERROR',
          'An email in the sheet is already on the list. Upload it again to see which.'
        );
      }
      fresh = still;
    }
  }

  if (added === null) {
    return _fail('BUSY', 'Could not give the juniors their codes - try again in a moment.');
  }
  skipped = clean.length - added.length;

  await logAction('JUNIORS_ADD', 'junior', null, {
    detail: { added: added.map((a) => a.junior_id), by: admin?.username },
  });
  return {
    success: true,
    added,
    skipped,
    message: `${added.length} added${skipped ? `, ${skipped} already on the list` : ''}.`,
  };
}

export async function listing() {
  if (_juniorOverrides.listing) {
    return _juniorOverrides.listing();
  }
  const [juniors, lunchRows] = await Promise.all([
    db.select(
      'juniors',
      'select=junior_id,name,email,food_preference,invite_status,invite_error,invited_at,created_at' +
        '&order=created_at.asc,name.asc'
    ),
    db.select(
      'food_attendance',
      `select=user_id,collected_at&user_id=like.${db.enc(`${JUNIOR_PREFIX}*`)}`
    ),
  ]);

  const lunch = Object.fromEntries(lunchRows.map((r) => [r.user_id, r.collected_at]));
  for (const j of juniors) {
    j.lunch_at = lunch[j.junior_id] ?? null;
  }

  const count = (pred) => juniors.filter(pred).length;
  return {
    success: true,
    juniors,
    counts: {
      total: juniors.length,
      sent: count((j) => j.invite_status === 'SENT'),
      failed: count((j) => j.invite_status === 'FAILED'),
      pending: count((j) => j.invite_status === 'PENDING'),
      veg: count((j) => j.food_preference === 'VEG'),
      non_veg: count((j) => j.food_preference === 'NON_VEG'),
      lunch: count((j) => Boolean(j.lunch_at)),
    },
  };
}

async function getJunior(juniorId) {
  const jid = String(juniorId || '').trim().toUpperCase();
  if (!JUNIOR_ID_RE.test(jid)) return null;
  return db.selectOne('juniors', `select=*&junior_id=eq.${db.enc(jid)}`);
}

export async function send(juniorId, admin, { resend = false } = {}) {
  void admin;
  const junior = await getJunior(juniorId);
  if (!junior) return _fail('NOT_FOUND', 'No junior with that code.');

  const jid = junior.junior_id;
  if (junior.invite_status === 'SENT' && !resend) {
    return _fail(
      'ALREADY_SENT',
      `${jid} already has their invite. Use Resend to send it again.`,
      { junior_id: jid }
    );
  }

  const stamp = junior.updated_at;
  const lock = stamp ? `&updated_at=eq.${db.enc(stamp)}` : '&updated_at=is.null';
  const locked = await db.update('juniors', `junior_id=eq.${db.enc(jid)}${lock}`, {
    updated_at: nowIso(),
  });
  if (!locked || locked.length === 0) {
    return _fail('BUSY', `${jid} is being sent from somewhere else right now.`, {
      junior_id: jid,
    });
  }

  const res = await sendJuniorInviteEmail({ ...junior, pass_code: jid });
  const ok = Boolean(res?.success);
  const updatePayload = {
    invite_status: ok ? 'SENT' : 'FAILED',
    invite_error: ok ? null : String(res?.error || 'Not sent').slice(0, 300),
    updated_at: nowIso(),
  };
  if (ok) updatePayload.invited_at = nowIso();

  try {
    await db.update('juniors', `junior_id=eq.${db.enc(jid)}`, updatePayload);
  } catch (e) {
    console.log(
      `[juniors] ${jid}: invite ${ok ? 'sent' : 'failed'} but the status was not saved: ${e?.message || e}`
    );
    if (ok) {
      return {
        success: true,
        junior_id: jid,
        invite_status: 'SENT',
        invited_at: updatePayload.invited_at,
        message: `Invite sent to ${junior.email} (the list may show it as not sent until refreshed).`,
      };
    }
  }

  await logAction(ok ? 'JUNIOR_INVITE' : 'JUNIOR_INVITE_FAILED', 'junior', null, {
    detail: { junior_id: jid, to: junior.email, error: updatePayload.invite_error },
  });
  if (!ok) {
    return _fail(
      'EMAIL_FAILED',
      `The invite to ${junior.email} could not be sent: ${updatePayload.invite_error}`,
      { junior_id: jid }
    );
  }
  return {
    success: true,
    junior_id: jid,
    invite_status: 'SENT',
    invited_at: updatePayload.invited_at,
    message: `Invite sent to ${junior.email}.`,
  };
}

export async function remove(juniorId, admin) {
  void admin;
  const junior = await getJunior(juniorId);
  if (!junior) return _fail('NOT_FOUND', 'No junior with that code.');

  const lunchRow = await db.selectOne(
    'food_attendance',
    `select=id&user_id=eq.${db.enc(junior.junior_id)}`
  );
  if (lunchRow) {
    return _fail(
      'LUNCH_TAKEN',
      `${junior.junior_id} has already collected lunch, so they stay on the list.`
    );
  }

  await db.del('juniors', `junior_id=eq.${db.enc(junior.junior_id)}`);
  await logAction('JUNIOR_REMOVE', 'junior', null, {
    detail: { junior_id: junior.junior_id, email: junior.email },
  });
  return { success: true, message: `${junior.junior_id} (${junior.name}) removed.` };
}
