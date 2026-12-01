/**
 * Zinnia 2026 — Excel Export (ExcelJS, server-side)
 */

import ExcelJS from 'exceljs';
import * as panel from './adminPanelService.js';
import * as rules from './rulesEngine.js';
import * as db from './zin26Db.js';
import { logAction } from './auditService.js';
import { isSpotNote } from './spotRegistrationService.js';

const HEADER_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF2C4788' },
};
const HEADER_FONT = { color: { argb: 'FFFFFFFF' }, bold: true, size: 10 };
const TITLE_FONT = { bold: true, size: 13 };
const MUTED_FONT = { color: { argb: 'FF5A6373' }, size: 10 };

export const TEXT_COLUMNS = new Set(['phone', 'txn_ref', 'user_id']);
export const ALL_SHEETS = ['participants', 'spot', 'teams', 'events', 'food', 'payments'];

export const PARTICIPANT_COLUMNS = [
  ['user_id', 'UserID'],
  ['name', 'Name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['college', 'College'],
  ['department', 'Department'],
  ['year', 'Year'],
  ['food', 'Food'],
  ['payment_status', 'Payment'],
  ['amount', 'Amount'],
  ['txn_ref', 'Txn reference'],
  ['has_screenshot', 'Screenshot'],
  ['events_count', 'Events'],
  ['event_list', 'Event list'],
  ['team_names', 'Teams'],
  ['registered_at', 'Registered at'],
];

export const FOOD_COLUMNS = [
  ['user_id', 'UserID'],
  ['name', 'Name'],
  ['college', 'College'],
  ['phone', 'Phone'],
  ['email', 'Email'],
  ['payment_status', 'Payment'],
];

export const PAYMENT_COLUMNS = [
  ['user_id', 'UserID'],
  ['name', 'Name'],
  ['college', 'College'],
  ['phone', 'Phone'],
  ['email', 'Email'],
  ['amount', 'Amount'],
  ['txn_ref', 'Txn reference'],
  ['payment_status', 'Status'],
  ['has_screenshot', 'Screenshot'],
  ['events_count', 'Events'],
];

export const SPOT_COLUMNS = [
  ['user_id', 'UserID'],
  ['name', 'Name'],
  ['college', 'College'],
  ['phone', 'Phone'],
  ['email', 'Email'],
  ['food', 'Food'],
  ['amount', 'Amount'],
  ['spot_method', 'Paid by'],
  ['spot_desk', 'Collected by'],
  ['payee_bank', 'UPI account'],
  ['payment_status', 'Payment'],
  ['events_count', 'Events'],
  ['event_list', 'Event list'],
  ['team_names', 'Teams'],
  ['registered_at', 'Registered at'],
];

export const EVENT_COLUMNS = [
  ['team_name', 'Team'],
  ['team_status', 'Team status'],
  ['user_id', 'UserID'],
  ['name', 'Name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['college', 'College'],
  ['food', 'Food'],
  ['payment_status', 'Payment'],
  ['role', 'Role'],
  ['accept_status', 'Accepted'],
];

export const EVENT_COLUMNS_WITH_TOPIC = [
  ...EVENT_COLUMNS.slice(0, 2),
  ['topic', 'Topic'],
  ...EVENT_COLUMNS.slice(2),
];

const TEAM_ONLY_KEYS = new Set(['team_name', 'team_status', 'role', 'accept_status']);
export const EVENT_COLUMNS_INDIVIDUAL = EVENT_COLUMNS.filter((c) => !TEAM_ONLY_KEYS.has(c[0]));

export const TEAM_COLUMNS = [
  ['team_id', 'Team ID'],
  ['event_name', 'Event'],
  ['team_name', 'Team'],
  ['topic', 'Topic'],
  ['status', 'Status'],
  ['captain_user_id', 'Captain UserID'],
  ['captain_name', 'Captain'],
  ['members', 'Members'],
  ['pending_count', 'Awaiting reply'],
  ['created_at', 'Created'],
];

function safeSheetName(name, used) {
  const base =
    String(name || 'Sheet')
      .replace(/[[\]:*?/\\]/g, '-')
      .trim()
      .slice(0, 31) || 'Sheet';
  let candidate = base;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n})`;
    candidate = base.slice(0, 31 - suffix.length) + suffix;
    n += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function columnLetter(colIndex1Based) {
  let num = colIndex1Based;
  let s = '';
  while (num > 0) {
    const mod = (num - 1) % 26;
    s = String.fromCharCode(65 + mod) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
}

function addSheet(wb, title, columns, rows, usedNames) {
  const ws = wb.addWorksheet(safeSheetName(title, usedNames), {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const keys = columns.map(([k]) => k);
  const labels = columns.map(([, lbl]) => lbl);

  const headerRow = ws.addRow(labels);
  headerRow.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle' };
  });

  const widths = labels.map((lbl) => lbl.length);
  let count = 0;
  for (const row of rows) {
    const values = keys.map((key, i) => {
      let v = row[key];
      if (typeof v === 'boolean') v = v ? 'Yes' : 'No';
      else if (Array.isArray(v)) v = v.map(String).join(', ');
      if (count < 300) {
        widths[i] = Math.max(widths[i], v !== null && v !== undefined ? String(v).length : 0);
      }
      return v ?? null;
    });
    const added = ws.addRow(values);
    keys.forEach((key, i) => {
      if (TEXT_COLUMNS.has(key)) {
        added.getCell(i + 1).numFmt = '@';
      }
    });
    count += 1;
  }

  keys.forEach((key, i) => {
    const col = ws.getColumn(i + 1);
    col.width = Math.min(Math.max(widths[i] + 3, 9), 46);
    if (TEXT_COLUMNS.has(key)) col.numFmt = '@';
  });

  if (count > 0 && keys.length > 0) {
    ws.autoFilter = `A1:${columnLetter(keys.length)}${count + 1}`;
  }
  return count;
}

function eventColumns(code) {
  if (rules.TOPIC_EVENTS.has(code)) return EVENT_COLUMNS_WITH_TOPIC;
  const ev = rules.EVENTS[code];
  if (ev && ev.max_team <= 1) return EVENT_COLUMNS_INDIVIDUAL;
  return EVENT_COLUMNS;
}

function formatSummaryDate(d = new Date()) {
  const day = String(d.getDate()).padStart(2, '0');
  const month = d.toLocaleString('en-US', { month: 'long' });
  const year = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${day} ${month} ${year}, ${hh}:${mm}`;
}

function formatFilenameStamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function fillSummarySheet(ws, admin, sheets, counts) {
  ws.getCell('A1').value = 'Zinnia 2026 — Registration export';
  ws.getCell('A1').font = TITLE_FONT;
  ws.getCell('A3').value = 'Generated';
  ws.getCell('B3').value = formatSummaryDate();
  ws.getCell('A4').value = 'Generated by';
  ws.getCell('B4').value = admin?.name || 'admin';
  ws.getCell('A5').value = 'Sheets';
  ws.getCell('B5').value = sheets.join(', ');
  for (const r of [3, 4, 5]) {
    ws.getCell(`A${r}`).font = MUTED_FONT;
  }

  ws.getCell('A7').value = 'Sheet';
  ws.getCell('B7').value = 'Rows';
  for (const ref of ['A7', 'B7']) {
    ws.getCell(ref).fill = HEADER_FILL;
    ws.getCell(ref).font = HEADER_FONT;
  }

  let r = 8;
  for (const [name, n] of Object.entries(counts)) {
    ws.getCell(`A${r}`).value = name;
    ws.getCell(`B${r}`).value = n;
    r += 1;
  }

  ws.getColumn(1).width = 34;
  ws.getColumn(2).width = 46;
}

async function participantRows() {
  const [queue, teamList, regList] = await Promise.all([
    panel._queue_rows(),
    panel._teams(),
    panel._registrations(),
  ]);
  const teams = Object.fromEntries(teamList.map((t) => [t.team_id, t.team_name]));
  const teamNames = {};
  for (const r of regList) {
    if (r.team_id && teams[r.team_id]) {
      if (!teamNames[r.user_id]) teamNames[r.user_id] = [];
      teamNames[r.user_id].push(teams[r.team_id]);
    }
  }

  const out = queue.map((r) => ({
    ...r,
    food: r.food_preference,
    has_screenshot: Boolean(r.screenshot_url),
    team_names:
      [...new Set(teamNames[r.user_id] || [])].sort().join(', ') || null,
  }));
  out.sort((a, b) => String(a.user_id || '').localeCompare(String(b.user_id || '')));
  return out;
}

function spotRows(participants) {
  const out = [];
  for (const r of participants) {
    const note = String(r.approval_note || '');
    if (!isSpotNote(note)) continue;
    const parts = note.split('|').map((p) => p.trim());
    const method = parts.length > 2 ? parts[1] : '';
    const desk = parts.length > 2 ? parts[2].replace('collected by', '').trim() : '';
    out.push({ ...r, spot_method: method, spot_desk: desk });
  }
  out.sort((a, b) => String(b.registered_at || '').localeCompare(String(a.registered_at || '')));
  return out;
}

async function teamRows() {
  const [eventList, peopleList, memberList, teamList] = await Promise.all([
    panel._events(),
    panel._participants(),
    panel._team_members(),
    panel._teams(),
  ]);
  const events = Object.fromEntries(eventList.map((e) => [e.code, e.name]));
  const people = Object.fromEntries(peopleList.map((p) => [p.user_id, p]));
  const members = {};
  for (const m of memberList) {
    if (!members[m.team_id]) members[m.team_id] = [];
    members[m.team_id].push(m);
  }

  const out = teamList.map((t) => {
    const ms = [...(members[t.team_id] || [])];
    ms.sort((a, b) => {
      const aNotCap = a.role !== 'CAPTAIN' ? 1 : 0;
      const bNotCap = b.role !== 'CAPTAIN' ? 1 : 0;
      if (aNotCap !== bNotCap) return aNotCap - bNotCap;
      return String(people[a.user_id]?.name || '').localeCompare(
        String(people[b.user_id]?.name || '')
      );
    });
    return {
      team_id: t.team_id,
      event_code: t.event_code,
      event_name: events[t.event_code] || t.event_code,
      team_name: t.team_name,
      topic: t.topic,
      status: t.status,
      captain_user_id: t.captain_user_id,
      captain_name: people[t.captain_user_id || '']?.name,
      members: ms
        .map((m) => `${m.user_id} ${people[m.user_id]?.name || ''}`.trim())
        .join(', '),
      pending_count: ms.filter(
        (m) => String(m.accept_status || '').toUpperCase() === 'PENDING'
      ).length,
      created_at: t.created_at,
    };
  });

  out.sort((a, b) => {
    const ea = a.event_name || '';
    const eb = b.event_name || '';
    if (ea !== eb) return ea.localeCompare(eb);
    return (a.team_name || '').localeCompare(b.team_name || '');
  });
  return out;
}

function matchFilters(row, filters) {
  const college = (filters.college || '').trim().toLowerCase();
  if (college && !String(row.college || '').toLowerCase().includes(college)) {
    return false;
  }
  const status = (filters.payment_status || '').trim().toUpperCase();
  if (status && status !== 'ALL' && String(row.payment_status || '').toUpperCase() !== status) {
    return false;
  }
  return true;
}

async function collectSheets(sheets, filters = null, admin = null, onlyEvent = '') {
  const flt = filters || {};
  const adm = admin || {};
  const role = String(adm.role || '').toUpperCase();
  const requested = sheets && sheets.length > 0 ? sheets : ['participants'];
  const requestedSet = new Set(requested);

  const out = [];
  await panel.cachedReads(async () => {
    let participants = [];
    if (
      ['participants', 'spot', 'food', 'payments'].some((s) => requestedSet.has(s))
    ) {
      participants = (await participantRows()).filter((r) => matchFilters(r, flt));
    }

    if (requestedSet.has('participants')) {
      out.push(['All Participants', PARTICIPANT_COLUMNS, participants]);
    }
    if (requestedSet.has('spot')) {
      out.push(['On-spot Desk', SPOT_COLUMNS, spotRows(participants)]);
    }
    if (requestedSet.has('teams')) {
      out.push(['Teams', TEAM_COLUMNS, await teamRows()]);
    }
    if (requestedSet.has('events')) {
      const allowed = new Set(adm.allowed_events || []);
      let catalog = await db.select('events', 'select=code,name&order=sort_order');
      if (onlyEvent) catalog = catalog.filter((e) => e.code === onlyEvent);
      if (role === 'EVENT_COORDINATOR') catalog = catalog.filter((e) => allowed.has(e.code));
      for (const ev of catalog) {
        const rows = (await panel._event_roster_rows(ev.code)).filter((r) =>
          matchFilters(r, flt)
        );
        out.push([ev.name, eventColumns(ev.code), rows]);
      }
    }
    if (requestedSet.has('food')) {
      out.push([
        'Food - Veg',
        FOOD_COLUMNS,
        participants.filter((r) => String(r.food || '').toUpperCase() === 'VEG'),
      ]);
      out.push([
        'Food - Non-Veg',
        FOOD_COLUMNS,
        participants.filter((r) => String(r.food || '').toUpperCase() === 'NON_VEG'),
      ]);
    }
    if (requestedSet.has('payments')) {
      const verified = participants.filter(
        (r) => String(r.payment_status || '').toUpperCase() === 'APPROVED'
      );
      const unverified = participants.filter(
        (r) => String(r.payment_status || '').toUpperCase() !== 'APPROVED'
      );
      out.push(['Payment - Verified', PAYMENT_COLUMNS, verified]);
      out.push(['Payment - Not Verified', PAYMENT_COLUMNS, unverified]);
    }
  });

  return out;
}

export async function buildWorkbook(
  sheets,
  filters = null,
  admin = null,
  onlyEvent = ''
) {
  const flt = filters || {};
  const adm = admin || {};
  const requested = sheets && sheets.length > 0 ? sheets : ['participants'];

  const collected = await collectSheets(requested, flt, adm, onlyEvent);
  const wb = new ExcelJS.Workbook();
  const summaryWs = wb.addWorksheet('Summary');
  const usedNames = new Set(['summary']);
  const counts = {};

  for (const [title, columns, rows] of collected) {
    counts[title] = addSheet(wb, title, columns, rows, usedNames);
  }
  fillSummarySheet(summaryWs, adm, requested, counts);

  const rawBuf = await wb.xlsx.writeBuffer();
  const buf = Buffer.from(rawBuf);

  const stamp = formatFilenameStamp();
  const slug = onlyEvent ? `_${onlyEvent.toLowerCase()}` : '';
  const filename = `zinnia2026_registrations${slug}_${stamp}.xlsx`;

  await logAction('EXPORT', null, null, {
    detail: { sheets: requested, filters: flt, rows: counts, event: onlyEvent || null },
  });
  return [buf, filename, counts];
}

export async function preview(sheets, filters = null, admin = null) {
  const collected = await collectSheets(sheets, filters, admin);
  const out = {};
  for (const [title, , rows] of collected) {
    out[title] = rows.length;
  }
  return out;
}

function cellValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map(String).join(', ');
  if (value instanceof Date) return value.toISOString();
  return value;
}

export async function syncPayload(sheets = null, admin = null) {
  const collected = await collectSheets(sheets || ALL_SHEETS, {}, admin || {});
  const tabs = collected.map(([title, columns, rows]) => {
    const keys = columns.map(([k]) => k);
    return {
      name: title,
      headers: columns.map(([, label]) => label),
      text_columns: keys.reduce((acc, k, i) => {
        if (TEXT_COLUMNS.has(k)) acc.push(i);
        return acc;
      }, []),
      rows: rows.map((r) => keys.map((k) => cellValue(r[k]))),
    };
  });

  return {
    success: true,
    generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    tabs,
  };
}
