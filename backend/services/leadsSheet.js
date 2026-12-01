/**
 * Registration leads -> a separate Google Sheet.
 */

import '../config/env.js';

export const FIELDS = [
  'name',
  'email',
  'phone',
  'college',
  'department',
  'year',
  'food_preference',
];

export const DEADLINE_SECONDS = 4.0;
const DEADLINE_MS = DEADLINE_SECONDS * 1000;

let _postImpl = null;

export function setPostImpl(fn) {
  _postImpl = fn;
}

function config() {
  return [
    (process.env.LEADS_SHEET_URL || '').trim(),
    (process.env.LEADS_SHEET_KEY || '').trim(),
  ];
}

async function defaultPost(url, key, details, timeoutMs) {
  const filtered = {};
  for (const k of FIELDS) {
    filtered[k] = details?.[k];
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, details: filtered }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (res.status >= 400) {
    console.log(`[leads_sheet] web app answered HTTP ${res.status}`);
    return;
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    console.log(
      '[leads_sheet] web app did not return JSON - check it is deployed with access set to Anyone'
    );
    return;
  }
  if (!body?.ok) {
    console.log(`[leads_sheet] web app refused the row: ${body?.error || 'unknown'}`);
  }
}

async function safePost(url, key, details) {
  try {
    if (_postImpl) {
      await _postImpl(url, key, details);
    } else {
      await defaultPost(url, key, details, DEADLINE_MS);
    }
  } catch (e) {
    console.log(`[leads_sheet] post failed: ${e?.name || 'Error'}`);
  }
}

/**
 * Start copying details to the leads sheet asynchronously. Returns a handle for finish(), or null.
 */
export function capture(details) {
  try {
    const [url, key] = config();
    if (!url || !key) return null;
    const payload = {};
    for (const k of FIELDS) payload[k] = details?.[k];
    const deadlineMs = Date.now() + DEADLINE_MS;
    const promise = safePost(url, key, payload);
    return { promise, deadlineMs };
  } catch (e) {
    console.log(`[leads_sheet] could not start capture: ${e?.name || 'Error'}`);
    return null;
  }
}

/**
 * Wait for the write, but never past its deadline.
 */
export async function finish(handle) {
  if (!handle) return;
  try {
    const remaining = handle.deadlineMs - Date.now();
    if (remaining <= 0) return;
    let timer;
    await Promise.race([
      handle.promise,
      new Promise((resolve) => {
        timer = setTimeout(resolve, remaining);
      }),
    ]);
    if (timer) clearTimeout(timer);
  } catch (e) {
    console.log(`[leads_sheet] could not finish capture: ${e?.name || 'Error'}`);
  }
}
