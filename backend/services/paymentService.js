/**
 * Zinnia 2026 — Legacy Payment Service Layer
 */

import '../config/env.js';
import fs from 'node:fs';
import path from 'node:path';
import { backendDir } from '../config/env.js';
import { SUPABASE_URL, getHeaders } from '../config/supabase.js';
import { triggerPassportDispatch } from './passportService.js';
import { APP_BASE_URL, sendPaymentRejectedEmail } from './emailService.js';
import { enc } from './zin26Db.js';

const DATA_FILE = path.join(backendDir, 'data', 'payments.json');

async function safeSupabaseGet(url, headers) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(4000) });
    if (r.status === 200) return [true, await r.json()];
    return [false, []];
  } catch (e) {
    console.log(`[Supabase REST Notice] GET failed (${url}): ${e?.message || e}`);
    return [false, []];
  }
}

async function safeSupabasePatch(url, headers, jsonData) {
  try {
    const r = await fetch(url, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(jsonData),
      signal: AbortSignal.timeout(4000),
    });
    if (r.status === 200 || r.status === 204) {
      const text = await r.text();
      return [true, text ? JSON.parse(text) : {}];
    }
    return [false, {}];
  } catch (e) {
    console.log(`[Supabase REST Notice] PATCH failed (${url}): ${e?.message || e}`);
    return [false, {}];
  }
}

async function safeSupabasePost(url, headers, jsonData) {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(jsonData),
      signal: AbortSignal.timeout(4000),
    });
    if (r.status === 200 || r.status === 201) {
      const text = await r.text();
      return [true, text ? JSON.parse(text) : {}];
    }
    return [false, {}];
  } catch (e) {
    console.log(`[Supabase REST Notice] POST failed (${url}): ${e?.message || e}`);
    return [false, {}];
  }
}

export function loadLocalPayments() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
  } catch {
    // Ignore corrupt/missing cache
  }
  return {};
}

export function saveLocalPayment(teamId, record) {
  try {
    const data = loadLocalPayments();
    data[teamId] = record;
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.log(`[PaymentStore Error] ${e?.message || e}`);
  }
}

export async function getPaymentRecord(teamId) {
  const headers = getHeaders();
  const [okP, resP] = await safeSupabaseGet(
    `${SUPABASE_URL}/rest/v1/pending_registrations?team_id=eq.${enc(teamId)}&select=*`,
    headers
  );
  if (okP && Array.isArray(resP) && resP.length > 0) return resP[0];

  const [ok, res] = await safeSupabaseGet(
    `${SUPABASE_URL}/rest/v1/team_payments?team_id=eq.${enc(teamId)}&select=*`,
    headers
  );
  if (ok && Array.isArray(res) && res.length > 0) return res[0];

  return loadLocalPayments()[teamId] || null;
}

export function getFeePerHead() {
  const val = Number.parseInt(process.env.REGISTRATION_FEE_PER_HEAD || '250', 10);
  return Number.isNaN(val) ? 250 : val;
}

export async function submitPaymentService(teamId, utrNumber, submittedAmount) {
  const headers = getHeaders();
  if (!teamId) {
    return {
      success: false,
      status_code: 400,
      error_code: 'TEAM_NOT_FOUND',
      message: 'Team ID is required.',
    };
  }

  if (!utrNumber || typeof utrNumber !== 'string') {
    return {
      success: false,
      status_code: 400,
      error_code: 'INVALID_UTR',
      message: 'Transaction reference / UTR is required.',
    };
  }

  const cleanedUtr = utrNumber.trim().toUpperCase();
  if (cleanedUtr.length < 10 || cleanedUtr.length > 30 || !/^[A-Z0-9]+$/.test(cleanedUtr)) {
    return {
      success: false,
      status_code: 400,
      error_code: 'INVALID_UTR',
      message:
        'Transaction reference / UTR must be 10 to 30 alphanumeric characters (no spaces or special symbols).',
    };
  }

  const [okPu, resPu] = await safeSupabaseGet(
    `${SUPABASE_URL}/rest/v1/pending_registrations?utr_number=eq.${enc(cleanedUtr)}&select=team_id,payment_status`,
    headers
  );
  if (okPu && Array.isArray(resPu)) {
    const otherTeams = resPu.filter((p) => p.team_id !== teamId);
    if (otherTeams.length > 0) {
      return {
        success: false,
        status_code: 409,
        error_code: 'DUPLICATE_UTR',
        message: `Transaction reference '${cleanedUtr}' has already been submitted by another team (${otherTeams[0].team_id}). Each payment proof must be unique.`,
      };
    }
  }

  const [okU, resU] = await safeSupabaseGet(
    `${SUPABASE_URL}/rest/v1/team_payments?utr_number=eq.${enc(cleanedUtr)}&select=team_id,payment_status`,
    headers
  );
  if (okU && Array.isArray(resU)) {
    const otherTeams = resU.filter((p) => p.team_id !== teamId);
    if (otherTeams.length > 0) {
      return {
        success: false,
        status_code: 409,
        error_code: 'DUPLICATE_UTR',
        message: `Transaction reference '${cleanedUtr}' was already verified for another team (${otherTeams[0].team_id}).`,
      };
    }
  }

  const pending = (await getPaymentRecord(teamId)) || {};
  const members = pending.members || [];
  const memberCount = Array.isArray(members) && members.length > 0 ? members.length : 1;
  const perMemberFee = getFeePerHead();
  const calculatedExpected =
    pending.expected_amount || Math.max(perMemberFee, memberCount * perMemberFee);

  let amount = submittedAmount;
  if (!amount || amount <= 0) {
    amount = Number(calculatedExpected);
  }

  if (pending.payment_status === 'VERIFIED') {
    return {
      success: true,
      error_code: 'PAYMENT_ALREADY_VERIFIED',
      message: 'Payment for this team has already been verified.',
      team_id: teamId,
      payment_status: 'VERIFIED',
      utr_number: pending.utr_number || cleanedUtr,
      expected_amount: calculatedExpected,
      submitted_amount: pending.submitted_amount || calculatedExpected,
    };
  }

  const nowIso = new Date().toISOString();
  const payUpdate = {
    utr_number: cleanedUtr,
    submitted_amount: amount,
    expected_amount: calculatedExpected,
    payment_status: 'PENDING_VERIFICATION',
    rejection_reason: null,
    updated_at: nowIso,
  };

  const [okPatch, resPatch] = await safeSupabasePatch(
    `${SUPABASE_URL}/rest/v1/pending_registrations?team_id=eq.${enc(teamId)}`,
    headers,
    payUpdate
  );
  if (!okPatch) {
    const errPatchText = JSON.stringify(resPatch);
    if (
      errPatchText.includes('23505') ||
      errPatchText.includes('uq_pending_reg_utr') ||
      errPatchText.toLowerCase().includes('duplicate')
    ) {
      return {
        success: false,
        status_code: 409,
        error_code: 'DUPLICATE_UTR',
        message: `Transaction reference '${cleanedUtr}' has already been submitted by another team. Each payment proof must be unique.`,
      };
    }
    return {
      success: false,
      status_code: 500,
      error_code: 'PAYMENT_SUBMIT_FAILED',
      message: `Failed to record transaction reference: ${errPatchText}`,
    };
  }

  Object.assign(pending, payUpdate);
  saveLocalPayment(teamId, pending);

  return {
    success: true,
    message:
      'Payment proof recorded successfully! Transaction reference forwarded to treasurer for verification.',
    team_id: teamId,
    payment_status: 'PENDING_VERIFICATION',
    utr_number: cleanedUtr,
    member_count: memberCount,
    submitted_amount: amount,
    expected_amount: calculatedExpected,
  };
}

export async function getPaymentStatusService(teamId) {
  const headers = getHeaders();
  console.log(`\n[Payment Gateway] 🔍 Status requested for Team ID: ${teamId}`);

  const [okP, resP] = await safeSupabaseGet(
    `${SUPABASE_URL}/rest/v1/pending_registrations?team_id=eq.${enc(teamId)}&select=*`,
    headers
  );
  if (okP && Array.isArray(resP) && resP.length > 0) {
    const pending = resP[0];
    const members = pending.members || [];
    const memberCount = Array.isArray(members) ? members.length : 1;
    const expected = pending.expected_amount || memberCount * 250;
    return {
      success: true,
      team_id: teamId,
      team_name: pending.team_name || `Team ${teamId}`,
      payment: false,
      payment_status: pending.payment_status || 'AWAITING_PAYMENT',
      member_count: memberCount,
      members,
      registered_events: pending.registered_events || [],
      expected_amount: expected,
      submitted_amount: pending.submitted_amount || expected,
      utr_number: pending.utr_number,
      rejection_reason: pending.rejection_reason,
      created_at: pending.created_at,
      updated_at: pending.updated_at,
    };
  }

  const [okT, resT] = await safeSupabaseGet(
    `${SUPABASE_URL}/rest/v1/teams?team_id=eq.${enc(teamId)}&select=team_id,team_name,payment_status`,
    headers
  );
  if (okT && Array.isArray(resT) && resT.length > 0) {
    const team = resT[0];
    const [okM, resM] = await safeSupabaseGet(
      `${SUPABASE_URL}/rest/v1/team_members?team_id=eq.${enc(teamId)}&select=id,name,email,phone,food_preference,is_leader`,
      headers
    );
    const membersList = okM && Array.isArray(resM) ? resM : [];
    const memberCount = Math.max(1, membersList.length);
    const expectedAmount = memberCount * 250;

    const [okPay, resPay] = await safeSupabaseGet(
      `${SUPABASE_URL}/rest/v1/team_payments?team_id=eq.${enc(teamId)}&select=*`,
      headers
    );
    const payment = okPay && Array.isArray(resPay) && resPay.length > 0 ? resPay[0] : {};

    return {
      success: true,
      team_id: teamId,
      team_name: team.team_name || `Team ${teamId}`,
      payment: true,
      payment_status: 'VERIFIED',
      member_count: memberCount,
      members: membersList,
      expected_amount: payment.expected_amount || expectedAmount,
      submitted_amount: payment.submitted_amount || expectedAmount,
      utr_number: payment.utr_number,
      rejection_reason: null,
      payment_verified_at: payment.payment_verified_at,
    };
  }

  const local = loadLocalPayments()[teamId];
  if (local) {
    const members = local.members || [];
    const memberCount = Array.isArray(members) ? members.length : 1;
    const expected = local.expected_amount || memberCount * 250;
    return {
      success: true,
      team_id: teamId,
      team_name: local.team_name || `Team ${teamId}`,
      payment: local.payment_status === 'VERIFIED',
      payment_status: local.payment_status || 'AWAITING_PAYMENT',
      member_count: memberCount,
      members,
      expected_amount: expected,
      submitted_amount: local.submitted_amount || expected,
      utr_number: local.utr_number,
      rejection_reason: local.rejection_reason,
    };
  }

  return {
    success: false,
    error_code: 'NOT_FOUND',
    message: `No registration found with Team ID ${teamId}`,
  };
}

export async function verifyPaymentByTreasurer(
  teamId,
  action = 'VERIFY',
  reason = '',
  adminName = 'Treasurer'
) {
  const headers = getHeaders();
  const nowIso = new Date().toISOString();
  const act = action.toUpperCase();

  const pending = (await getPaymentRecord(teamId)) || { team_id: teamId };
  let members = pending.members || [];
  if (typeof members === 'string') {
    try {
      members = JSON.parse(members);
    } catch {
      members = [];
    }
  }

  if (act === 'VERIFY') {
    const [okRpc, resRpc] = await safeSupabasePost(
      `${SUPABASE_URL}/rest/v1/rpc/promote_pending_team`,
      headers,
      { p_team_id: teamId, p_admin: adminName }
    );
    if (!okRpc) {
      const errMsg =
        resRpc && typeof resRpc === 'object' ? resRpc.message || JSON.stringify(resRpc) : String(resRpc);
      const errStr = JSON.stringify(resRpc);
      if (
        errStr.includes('23505') ||
        errStr.toLowerCase().includes('duplicate') ||
        errStr.toLowerCase().includes('already registered')
      ) {
        return {
          success: false,
          error_code: 'DUPLICATE_EMAIL',
          message:
            'Cannot verify team: A member email is already registered in another verified team.',
        };
      }
      return {
        success: false,
        error_code: 'PROMOTION_FAILED',
        message: `Atomic promotion failed: ${errMsg}`,
      };
    }

    let dispatchRes = null;
    try {
      dispatchRes = await triggerPassportDispatch(teamId);
    } catch (e) {
      console.log(`[Treasurer Notice] Passport dispatch notification: ${e?.message || e}`);
    }

    pending.payment_status = 'VERIFIED';
    saveLocalPayment(teamId, pending);

    return {
      success: true,
      message: `Team ${teamId} verified and promoted to official symposium records. Gate passes dispatched!`,
      team_id: teamId,
      payment_status: 'VERIFIED',
      promotion: resRpc,
      dispatch: dispatchRes,
    };
  }

  const reasonText = reason || 'Invalid or unverified transaction reference.';
  await safeSupabasePatch(
    `${SUPABASE_URL}/rest/v1/pending_registrations?team_id=eq.${enc(teamId)}`,
    headers,
    {
      payment_status: 'REJECTED',
      rejection_reason: reasonText,
      updated_at: nowIso,
    }
  );

  pending.payment_status = 'REJECTED';
  pending.rejection_reason = reasonText;
  saveLocalPayment(teamId, pending);

  const emailErrors = [];
  let emailsSent = 0;
  const dispatchRows = [];

  try {
    const resubmitUrl = `${APP_BASE_URL}/payment?id=${teamId}&edit=true`;
    const rPrev = await fetch(
      `${SUPABASE_URL}/rest/v1/passport_dispatch?channel=eq.EMAIL&provider_ref=eq.REJECTION_NOTICE&status=eq.REJECTION_SENT&select=member_id,created_at`,
      { headers }
    );
    const alreadyNotified = new Set();
    if (rPrev.status === 200) {
      const prevRows = await rPrev.json();
      if (Array.isArray(prevRows)) {
        for (const disp of prevRows) alreadyNotified.add(disp.member_id);
      }
    }

    for (let idx = 0; idx < members.length; idx += 1) {
      const m = members[idx];
      const mEmail = (m.email || '').trim();
      if (!mEmail || alreadyNotified.has(mEmail)) continue;

      const cleanNum = teamId.replace('ZIN-', '');
      const mId = `ATT-${cleanNum}-${idx + 1}`;
      const mailRes = await sendPaymentRejectedEmail({
        member: m,
        team: pending,
        reason: reasonText,
        resubmit_url: resubmitUrl,
      });

      let dispatchStatus;
      if (mailRes.success) {
        emailsSent += 1;
        dispatchStatus = 'REJECTION_SENT';
      } else {
        dispatchStatus = 'FAILED';
        emailErrors.push(`${mEmail}: ${mailRes.error || 'Failed to dispatch email'}`);
      }

      dispatchRows.push({
        member_id: mId,
        channel: 'EMAIL',
        status: dispatchStatus,
        provider_ref: 'REJECTION_NOTICE',
        error_message: mailRes.error || null,
        created_at: nowIso,
        sent_at: dispatchStatus === 'REJECTION_SENT' ? nowIso : null,
      });
    }

    if (dispatchRows.length > 0) {
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/passport_dispatch`, {
          method: 'POST',
          headers,
          body: JSON.stringify(dispatchRows),
        });
      } catch (logErr) {
        console.log(`[Dispatch Log Notice] ${logErr?.message || logErr}`);
      }
    }
  } catch (e) {
    emailErrors.push(String(e?.message || e));
  }

  const response = {
    success: true,
    message: `Team ${teamId} payment rejected.`,
    team_id: teamId,
    payment_status: 'REJECTED',
    rejection_reason: reasonText,
    emails_sent: emailsSent,
  };
  if (emailErrors.length > 0) {
    response.email_warning = `Payment rejected, but email notification failed: ${emailErrors.join('; ')}`;
    response.email_failed = true;
  }
  return response;
}

export async function getPendingPaymentsService() {
  const headers = getHeaders();
  const [ok, res] = await safeSupabaseGet(
    `${SUPABASE_URL}/rest/v1/pending_registrations?order=created_at.desc`,
    headers
  );
  const records = ok && Array.isArray(res) ? [...res] : [];

  const localData = loadLocalPayments();
  const existingIds = new Set(
    records.filter((r) => r && typeof r === 'object').map((r) => r.team_id)
  );
  for (const [tid, rec] of Object.entries(localData)) {
    if (
      ['PENDING_VERIFICATION', 'AWAITING_PAYMENT', 'REJECTED'].includes(rec.payment_status) &&
      !existingIds.has(tid)
    ) {
      records.push(rec);
    }
  }

  const formatted = records.map((r) => {
    let members = r.members || [];
    if (typeof members === 'string') {
      try {
        members = JSON.parse(members);
      } catch {
        members = [];
      }
    }
    const memberCount = Array.isArray(members) ? members.length : 1;
    return {
      team_id: r.team_id,
      payment_status: r.payment_status,
      utr_number: r.utr_number,
      submitted_amount: r.submitted_amount,
      expected_amount: r.expected_amount || memberCount * 250,
      rejection_reason: r.rejection_reason,
      created_at: r.created_at,
      updated_at: r.updated_at,
      teams: {
        team_id: r.team_id,
        team_name: r.team_name,
        college: r.college,
        department: r.department,
        year: r.year,
        member_count: memberCount,
      },
    };
  });

  return { success: true, count: formatted.length, payments: formatted };
}
