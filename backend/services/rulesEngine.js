/**
 * Zinnia 2026 — server-side rule engine (doc §2, §2.1, §3).
 */

export const MORNING = 'MORNING';
export const AFTERNOON = 'AFTERNOON';
export const WINDOW_ORDER = [MORNING, AFTERNOON];

export const BLOCKS = {
  B1: { code: 'B1', label: '11:00 - 12:00', minutes: 60, window: MORNING },
  B2: { code: 'B2', label: '12:00 - 1:00', minutes: 60, window: MORNING },
  LUNCH: { code: 'LUNCH', label: '1:00 - 2:00', minutes: 60, window: null },
  B3: { code: 'B3', label: '2:00 - 2:30', minutes: 30, window: AFTERNOON },
  B4: { code: 'B4', label: '2:30 - 3:00', minutes: 30, window: AFTERNOON },
  PRIZE: { code: 'PRIZE', label: '3:00 - 4:00', minutes: 60, window: null },
};

export const WINDOWS = {
  [MORNING]: { code: MORNING, label: '11:00-1:00', total_minutes: 120 },
  [AFTERNOON]: { code: AFTERNOON, label: '2:00-3:00', total_minutes: 60 },
};

export const _CLOSES_DEFAULT = '2026-09-23T19:30:00+05:30';
export const _CLOSES_SHORT_FILM = '2026-09-20T23:59:59+05:30';

export const DISPLAY_ORDER = [
  'DEBUGGING',
  'LAST_SIGNAL',
  'LOST_IN_SQL',
  'GADGET_CODES',
  'PAPER_PRESENTATION',
  'BORDERLAND',
  'THINK_STRIKE_WIN',
  'PLOT_TWIST',
  'SHORT_FILM',
];

export function displayIndex(code) {
  const idx = DISPLAY_ORDER.indexOf(code);
  return idx === -1 ? DISPLAY_ORDER.length : idx;
}

export const TOPIC_EVENTS = new Set(['PAPER_PRESENTATION']);
export const TOPIC_MAX_LEN = 160;

export const EVENTS = {
  PAPER_PRESENTATION: {
    code: 'PAPER_PRESENTATION',
    name: 'Paper Verse',
    category: 'TECH',
    type: 'SLOT',
    min_team: 2,
    max_team: 3,
    capacity: 45,
    duration_min: 15,
    window: null,
    blocks: [],
    counts_toward_limit: true,
    reg_closes_at: _CLOSES_DEFAULT,
    is_active: true,
  },
  GADGET_CODES: {
    code: 'GADGET_CODES',
    name: 'Gadget Codes',
    category: 'TECH',
    type: 'FIXED',
    min_team: 2,
    max_team: 2,
    capacity: null,
    duration_min: 180,
    window: null,
    blocks: ['B1', 'B2', 'B3', 'B4'],
    counts_toward_limit: true,
    reg_closes_at: _CLOSES_DEFAULT,
    is_active: true,
  },
  LAST_SIGNAL: {
    code: 'LAST_SIGNAL',
    name: 'The Last Signal',
    category: 'TECH',
    type: 'RUNNING',
    min_team: 1,
    max_team: 1,
    capacity: null,
    duration_min: 30,
    window: MORNING,
    blocks: [],
    counts_toward_limit: true,
    reg_closes_at: _CLOSES_DEFAULT,
    is_active: true,
  },
  DEBUGGING: {
    code: 'DEBUGGING',
    name: 'Debugging Protocol',
    category: 'TECH',
    type: 'RUNNING',
    min_team: 1,
    max_team: 1,
    capacity: null,
    duration_min: 30,
    window: MORNING,
    blocks: [],
    counts_toward_limit: true,
    reg_closes_at: _CLOSES_DEFAULT,
    is_active: true,
  },
  LOST_IN_SQL: {
    code: 'LOST_IN_SQL',
    name: 'Lost in SQL',
    category: 'TECH',
    type: 'RUNNING',
    min_team: 1,
    max_team: 1,
    capacity: null,
    duration_min: 30,
    window: AFTERNOON,
    blocks: [],
    counts_toward_limit: true,
    reg_closes_at: _CLOSES_DEFAULT,
    is_active: true,
  },
  BORDERLAND: {
    code: 'BORDERLAND',
    name: 'Borderland @ GCEE',
    category: 'NON_TECH',
    type: 'FIXED',
    min_team: 2,
    max_team: 3,
    capacity: null,
    duration_min: 120,
    window: null,
    blocks: ['B2', 'B3', 'B4'],
    counts_toward_limit: true,
    reg_closes_at: _CLOSES_DEFAULT,
    is_active: true,
  },
  THINK_STRIKE_WIN: {
    code: 'THINK_STRIKE_WIN',
    name: 'Think, Strike, Win',
    category: 'NON_TECH',
    type: 'FIXED',
    min_team: 2,
    max_team: 3,
    capacity: null,
    duration_min: 60,
    window: null,
    blocks: ['B3', 'B4'],
    counts_toward_limit: true,
    reg_closes_at: _CLOSES_DEFAULT,
    is_active: true,
  },
  PLOT_TWIST: {
    code: 'PLOT_TWIST',
    name: 'Plot Twist',
    category: 'NON_TECH',
    type: 'FIXED',
    min_team: 2,
    max_team: 3,
    capacity: null,
    duration_min: 60,
    window: null,
    blocks: ['B3', 'B4'],
    counts_toward_limit: true,
    reg_closes_at: _CLOSES_DEFAULT,
    is_active: true,
  },
  SHORT_FILM: {
    code: 'SHORT_FILM',
    name: 'Short Film',
    category: 'NON_TECH',
    type: 'ONLINE',
    min_team: 1,
    max_team: 1,
    capacity: null,
    duration_min: 0,
    window: null,
    blocks: [],
    counts_toward_limit: false,
    reg_closes_at: _CLOSES_SHORT_FILM,
    is_active: true,
  },
};

export const FIXED_AFTERNOON = Object.values(EVENTS)
  .filter((e) => e.type === 'FIXED' && e.blocks.some((b) => BLOCKS[b]?.window === AFTERNOON))
  .map((e) => e.code);

export const DEFAULT_CONFIG = {
  max_counted_events: 3,
  allow_tight_b1: true,
  warn_tight_b1: true,
};

export class Warning {
  constructor(rule, code, message, requires_confirmation = true) {
    this.rule = rule;
    this.code = code;
    this.message = message;
    this.requires_confirmation = requires_confirmation;
  }
}

export class Decision {
  constructor({ ok, rule = '', code = '', message = '', warnings = [], user_id = '' }) {
    this.ok = ok;
    this.rule = rule;
    this.code = code;
    this.message = message;
    this.warnings = warnings;
    this.user_id = user_id;
  }

  asDict() {
    if (this.ok) {
      return {
        ok: true,
        warnings: this.warnings.map((w) => ({
          rule: w.rule,
          code: w.code,
          message: w.message,
          requires_confirmation: w.requires_confirmation,
        })),
      };
    }
    const out = { ok: false, rule: this.rule, code: this.code, message: this.message };
    if (this.user_id) out.user_id = this.user_id;
    return out;
  }
}

function ok(warnings = []) {
  return new Decision({ ok: true, warnings });
}

function no(rule, code, message, user_id = '') {
  return new Decision({ ok: false, rule, code, message, user_id });
}

function ev(code) {
  return EVENTS[code];
}

function isOnCampus(code) {
  return ev(code).type !== 'ONLINE';
}

function isFixedAfternoon(code) {
  return FIXED_AFTERNOON.includes(code);
}

function parseIso(value) {
  return new Date(value);
}

function computeLoad(codes) {
  const load = {
    [MORNING]: { available: WINDOWS[MORNING].total_minutes, used: 0 },
    [AFTERNOON]: { available: WINDOWS[AFTERNOON].total_minutes, used: 0 },
  };

  const blocked = new Set();
  for (const code of codes) {
    const e = ev(code);
    if (e.type === 'FIXED') {
      for (const b of e.blocks) blocked.add(b);
    }
  }

  for (const b of blocked) {
    const w = BLOCKS[b].window;
    if (w) load[w].available -= BLOCKS[b].minutes;
  }

  for (const code of codes) {
    const e = ev(code);
    if (e.type === 'RUNNING' && e.window) {
      load[e.window].used += e.duration_min;
    }
  }

  return load;
}

function headroom(slot) {
  return slot.available - slot.used;
}

function placeSlots(codes, load) {
  for (const code of codes) {
    const e = ev(code);
    if (e.type !== 'SLOT') continue;
    const candidates = WINDOW_ORDER.filter((w) => headroom(load[w]) >= e.duration_min).sort(
      (a, b) => headroom(load[b]) - headroom(load[a])
    );
    if (candidates.length === 0) return e;
    load[candidates[0]].used += e.duration_min;
  }
  return null;
}

function overflowingWindow(codes) {
  const load = computeLoad(codes);
  for (const w of WINDOW_ORDER) {
    if (load[w].used > load[w].available) return w;
  }
  if (placeSlots(codes, load)) {
    return [...WINDOW_ORDER].sort((a, b) => headroom(load[b]) - headroom(load[a]))[0];
  }
  return null;
}

function exactlyFilledWindows(codes) {
  const load = computeLoad(codes);
  if (placeSlots(codes, load)) return [];
  return WINDOW_ORDER.filter((w) => load[w].available > 0 && load[w].used === load[w].available);
}

let _nowFn = () => new Date();

export function __setNowFn(fn) {
  _nowFn = fn || (() => new Date());
}

export function canRegister({
  payment_status,
  event_code,
  existing,
  remaining_capacity = null,
  now = null,
  config = null,
  ignore_close_date = false,
}) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) };
  const currentNow = now || _nowFn();

  const target = EVENTS[event_code];
  if (!target) return no('R12', 'UNKNOWN_EVENT', 'Unknown event');

  const held = [...existing];
  void payment_status;

  if (held.includes(target.code)) {
    return no('R9', 'ALREADY_REGISTERED', 'Already registered');
  }

  if (!target.is_active) {
    return no('R12', 'EVENT_INACTIVE', 'Registrations closed');
  }
  if (remaining_capacity !== null && remaining_capacity !== undefined && remaining_capacity <= 0) {
    return no('R12', 'EVENT_FULL', 'Event full');
  }

  const deskOverride = ignore_close_date && isOnCampus(target.code);
  if (currentNow > parseIso(target.reg_closes_at) && !deskOverride) {
    return no('R14', 'REGISTRATION_CLOSED', `Registrations for ${target.name} have closed`);
  }

  if (target.type === 'ONLINE') {
    if (!held.some((c) => isOnCampus(c))) {
      return no('R7', 'NEEDS_ON_CAMPUS_EVENT', 'Register for at least one other event first');
    }
    return ok();
  }

  if (target.counts_toward_limit) {
    const counted = held.filter((c) => ev(c).counts_toward_limit).length;
    if (counted >= cfg.max_counted_events) {
      return no('R1', 'EVENT_LIMIT_REACHED', `Maximum ${cfg.max_counted_events} events reached`);
    }
  }

  if (target.code === 'GADGET_CODES' && held.some((c) => isOnCampus(c))) {
    return no('R2', 'GADGET_CODES_EXCLUSIVE', 'Gadget Codes runs all day and cannot be combined');
  }
  if (held.includes('GADGET_CODES')) {
    return no('R2', 'GADGET_CODES_EXCLUSIVE', 'Gadget Codes runs all day and cannot be combined');
  }

  if (isFixedAfternoon(target.code)) {
    const clash = held.find((c) => isFixedAfternoon(c));
    if (clash) {
      return no(
        'R3',
        'AFTERNOON_ALREADY_BOOKED',
        `You already have ${ev(clash).name} at 2:00-3:00`
      );
    }
  }

  if (target.code === 'LOST_IN_SQL') {
    const clash = held.find((c) => isFixedAfternoon(c));
    if (clash) {
      return no(
        'R5',
        'CLASHES_AFTERNOON',
        `Clashes with your 2:00-3:00 event (${ev(clash).name})`
      );
    }
  }
  if (isFixedAfternoon(target.code) && held.includes('LOST_IN_SQL')) {
    return no('R5', 'CLASHES_LOST_IN_SQL', 'Clashes with Lost in SQL');
  }

  const nxt = [...held, target.code];
  const overflow = overflowingWindow(nxt);
  if (overflow) {
    return no(
      overflow === MORNING ? 'R6' : 'R4',
      'WINDOW_BUDGET_EXCEEDED',
      `Not enough free time in ${WINDOWS[overflow].label}`
    );
  }

  const warnings = [];
  const tight = exactlyFilledWindows(nxt);
  const prevTight = exactlyFilledWindows(held);
  if (tight.length > 0 && !prevTight.includes(tight[0])) {
    if (!cfg.allow_tight_b1) {
      return no(
        'R15',
        'TIGHT_WINDOW_BLOCKED',
        `Not enough turnaround time between your ${WINDOWS[tight[0]].label} events`
      );
    }
    if (cfg.warn_tight_b1) {
      warnings.push(
        new Warning(
          'R15',
          'TIGHT_WINDOW',
          `These events fill ${WINDOWS[tight[0]].label} exactly - no gap between them. Register anyway?`
        )
      );
    }
  }

  return ok(warnings);
}

export function canCancel({ event_code, existing, now = null, ignore_close_date = false }) {
  const currentNow = now || _nowFn();

  const target = EVENTS[event_code];
  if (!target) return no('R14', 'UNKNOWN_EVENT', 'Unknown event');

  const held = [...existing];
  if (!held.includes(target.code)) {
    return no('R14', 'NOT_REGISTERED', `You are not registered for ${target.name}`);
  }

  const deskOverride = ignore_close_date && isOnCampus(target.code);
  if (currentNow > parseIso(target.reg_closes_at) && !deskOverride) {
    return no(
      'R14',
      'CANCELLATION_CLOSED',
      `Registration for ${target.name} has closed — cancellations are no longer possible`
    );
  }

  if (isOnCampus(target.code)) {
    const remaining = held.filter((c) => c !== target.code);
    const online = remaining.filter((c) => !isOnCampus(c));
    if (online.length > 0 && !remaining.some((c) => isOnCampus(c))) {
      const names = online.map((c) => ev(c).name).join(', ');
      return no(
        'R7',
        'WOULD_ORPHAN_ONLINE_EVENT',
        `${target.name} is your only on-campus event, and ${names} needs at least one. Cancel ` +
          `${names} first, then cancel ${target.name}.`
      );
    }
  }

  return ok();
}

export function canRegisterTeam({
  event_code,
  members,
  remaining_capacity = null,
  now = null,
  config = null,
  ignore_close_date = false,
}) {
  const target = EVENTS[event_code];
  if (!target) return no('R12', 'UNKNOWN_EVENT', 'Unknown event');

  const size = members.length;
  if (size < target.min_team || size > target.max_team) {
    const rng =
      target.min_team === target.max_team
        ? String(target.min_team)
        : `${target.min_team}-${target.max_team}`;
    return no(
      'R10',
      'TEAM_SIZE',
      `${target.name} needs ${rng} members (captain included); you have ${size}`
    );
  }

  const seen = new Set();
  for (const m of members) {
    const uid = m.user_id;
    if (seen.has(uid)) {
      return no('R9', 'DUPLICATE_MEMBER', `${uid} is listed twice in this team`, uid);
    }
    seen.add(uid);
  }

  const warnings = [];
  for (const m of members) {
    const decision = canRegister({
      payment_status: m.payment_status ?? 'PENDING',
      event_code,
      existing: m.existing ?? [],
      remaining_capacity,
      now,
      config,
      ignore_close_date,
    });
    if (!decision.ok) {
      return no(decision.rule, decision.code, `${m.user_id}: ${decision.message}`, m.user_id);
    }
    warnings.push(...decision.warnings);
  }

  return ok(warnings);
}

export function evaluateCatalog({
  payment_status,
  existing,
  capacity_by_event = null,
  now = null,
  config = null,
  ignore_close_date = false,
}) {
  const held = new Set(existing);
  const capMap = capacity_by_event || {};
  const out = [];

  const sorted = Object.values(EVENTS).sort((a, b) => displayIndex(a.code) - displayIndex(b.code));
  for (const event of sorted) {
    if (!event.is_active) continue;

    const base = {
      event_code: event.code,
      display_order: displayIndex(event.code) + 1,
      name: event.name,
      category: event.category,
      min_team: event.min_team,
      max_team: event.max_team,
      is_team_event: event.min_team > 1,
      allows_team: event.max_team > 1,
    };

    if (held.has(event.code)) {
      out.push({ ...base, state: 'REGISTERED' });
      continue;
    }

    const decision = canRegister({
      payment_status,
      event_code: event.code,
      existing: [...held],
      remaining_capacity: capMap[event.code],
      now,
      config,
      ignore_close_date,
    });

    if (decision.ok) {
      out.push({
        ...base,
        state: 'AVAILABLE',
        warnings: decision.warnings.map((w) => w.message),
      });
    } else {
      const full = decision.code === 'EVENT_FULL' || decision.code === 'REGISTRATION_CLOSED';
      out.push({
        ...base,
        state: full ? 'FULL' : 'BLOCKED',
        reason: decision.message,
        rule: decision.rule,
      });
    }
  }

  return out;
}
