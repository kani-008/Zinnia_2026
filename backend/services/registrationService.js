/**
 * Zinnia 2026 — Legacy Team Registration Service Layer
 */

import crypto from 'node:crypto';
import { SUPABASE_URL, getHeaders } from '../config/supabase.js';
import { saveLocalPayment } from './paymentService.js';
import { enc } from './zin26Db.js';

export const OFFICIAL_EVENT_REGISTRY = {
  debugging: { id: 'debugging', code: '01', mission_name: 'DEBUGGING', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'the-last-signal': { id: 'the-last-signal', code: '02', mission_name: 'THE LAST SIGNAL', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'lost-at-sql': { id: 'lost-at-sql', code: '03', mission_name: 'LOST AT SQL', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'gadget-codes': { id: 'gadget-codes', code: '04', mission_name: 'GADGET CODES', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'paper-presentation': { id: 'paper-presentation', code: '05', mission_name: 'PAPER VERSE', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'borderland-at-gcee': { id: 'borderland-at-gcee', code: '06', mission_name: 'BORDERLAND AT GCEE', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'think-strike-and-win': { id: 'think-strike-and-win', code: '07', mission_name: 'THINK, STRIKE AND WIN', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'plot-twist': { id: 'plot-twist', code: '08', mission_name: 'PLOT TWIST', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'short-flim': { id: 'short-flim', code: '09', mission_name: 'SHORT FILM', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'short-film': { id: 'short-flim', code: '09', mission_name: 'SHORT FILM', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'borderland-at-gce': { id: 'borderland-at-gcee', code: '06', mission_name: 'BORDERLAND AT GCEE', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
  'think-strike-win': { id: 'think-strike-and-win', code: '07', mission_name: 'THINK, STRIKE AND WIN', team_size_min: 1, team_size_max: 2, status: 'AVAILABLE' },
};

export const FALLBACK_EVENTS = OFFICIAL_EVENT_REGISTRY;

export function generateTeamId() {
  const num = crypto.randomInt(1000, 10000);
  return `ZIN-2026-${num}`;
}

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

async function safeSupabasePost(url, headers, jsonData, logError = true) {
  try {
    const reqHeaders = { ...headers, Prefer: 'return=representation' };
    const r = await fetch(url, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(jsonData),
      signal: AbortSignal.timeout(5000),
    });
    const text = await r.text();
    if (r.status === 200 || r.status === 201) {
      return [true, text ? JSON.parse(text) : {}];
    }
    if (logError) console.log(`[Supabase POST Error] HTTP ${r.status}: ${text}`);
    return [false, { status_code: r.status, text }];
  } catch (e) {
    if (logError) console.log(`[Supabase POST Exception] ${e?.message || e}`);
    return [false, { error: String(e?.message || e) }];
  }
}

export async function registerTeamService(data) {
  try {
    const headers = getHeaders();

    const teamName = (data.team_name || '').trim();
    const college = (data.college || '').trim();
    const department = (data.department || 'CSE').trim();
    const year = String(data.year || 'III').trim();
    const selectedEventIds = data.selected_event_ids || data.registered_events || [];
    const members = data.members || [];

    if (!teamName) {
      return {
        success: false,
        error_code: 'INVALID_TEAM_NAME',
        message: 'Team name is required.',
      };
    }
    if (!college) {
      return {
        success: false,
        error_code: 'INVALID_COLLEGE',
        message: 'College name is required.',
      };
    }
    if (!Array.isArray(members) || members.length === 0) {
      return {
        success: false,
        error_code: 'INVALID_TEAM_SIZE',
        message: 'At least one team member is required.',
      };
    }
    if (!Array.isArray(selectedEventIds) || selectedEventIds.length === 0) {
      return {
        success: false,
        error_code: 'EVENT_NOT_FOUND',
        message: 'At least one event must be selected.',
      };
    }

    if (selectedEventIds.length !== new Set(selectedEventIds).size) {
      return {
        success: false,
        error_code: 'DUPLICATE_EVENT',
        message: 'Duplicate events selected in registration.',
      };
    }

    const memberEmails = members
      .filter((m) => m.email)
      .map((m) => String(m.email).trim().toLowerCase());
    if (memberEmails.length !== new Set(memberEmails).size) {
      return {
        success: false,
        error_code: 'DUPLICATE_EMAIL',
        message: 'Duplicate email addresses in member list.',
      };
    }

    const eventsDict = { ...FALLBACK_EVENTS };
    const [okEv, dbEvs] = await safeSupabaseGet(`${SUPABASE_URL}/rest/v1/events?select=*`, headers);
    if (okEv && Array.isArray(dbEvs) && dbEvs.length > 0) {
      for (const ev of dbEvs) {
        if (ev.id) eventsDict[ev.id] = ev;
      }
    }

    let hasSingleEventOnly = false;
    for (const evId of selectedEventIds) {
      const eventObj = eventsDict[evId];
      if (!eventObj) {
        return {
          success: false,
          error_code: 'EVENT_NOT_FOUND',
          message: `Event '${evId}' does not exist in symposium registry.`,
        };
      }
      const status = String(eventObj.status || 'AVAILABLE').toUpperCase();
      if (status === 'FULL') {
        return {
          success: false,
          error_code: 'EVENT_FULL',
          message: `Registration for '${eventObj.mission_name}' is full.`,
        };
      }
      if (status !== 'AVAILABLE') {
        return {
          success: false,
          error_code: 'EVENT_NOT_AVAILABLE',
          message: `Event '${eventObj.mission_name}' is currently ${status} and not open for registration.`,
        };
      }

      const minSize = Number.parseInt(eventObj.team_size_min ?? 1, 10);
      const maxSize = Number.parseInt(eventObj.team_size_max ?? 10, 10);
      if (members.length < minSize || members.length > maxSize) {
        return {
          success: false,
          error_code: 'INVALID_TEAM_SIZE',
          message: `Event '${eventObj.mission_name}' requires team size between ${minSize} and ${maxSize} (provided: ${members.length}).`,
        };
      }

      if (eventObj.is_single_event_only) hasSingleEventOnly = true;
    }

    const expectedAmount = Math.max(250, members.length * 250);
    if (hasSingleEventOnly && selectedEventIds.length > 1) {
      return {
        success: false,
        error_code: 'SINGLE_EVENT_RESTRICTION',
        message: 'One of the selected events is restricted to single-event participation only.',
      };
    }

    for (const email of memberEmails) {
      const [ok, res] = await safeSupabaseGet(
        `${SUPABASE_URL}/rest/v1/team_members?email=eq.${enc(email)}&select=id,name`,
        headers
      );
      if (ok && Array.isArray(res) && res.length > 0) {
        return {
          success: false,
          error_code: 'DUPLICATE_EMAIL',
          message: `Email '${email}' is already registered by attendee '${res[0].name}'.`,
        };
      }

      const [okPe, resPe] = await safeSupabaseGet(
        `${SUPABASE_URL}/rest/v1/pending_registration_emails?email=eq.${enc(email)}&select=email,team_id`,
        headers
      );
      if (okPe && Array.isArray(resPe) && resPe.length > 0) {
        return {
          success: false,
          error_code: 'DUPLICATE_EMAIL',
          message: `Email '${email}' is already registered in pending queue (Team ${resPe[0].team_id}).`,
        };
      }
    }

    const teamId = generateTeamId();
    const formattedMembers = [];
    let leaderAssigned = false;

    for (let idx = 0; idx < members.length; idx += 1) {
      const m = members[idx];
      let isLeader = false;
      if (!leaderAssigned && (m.is_leader || idx === 0)) {
        isLeader = true;
        leaderAssigned = true;
      }
      formattedMembers.push({
        name: (m.name || '').trim(),
        email: (m.email || '').trim().toLowerCase(),
        phone: (m.phone || '').trim(),
        is_leader: isLeader,
        food_preference: String(m.food_preference || 'VEG').toUpperCase(),
      });
    }

    const pendingRow = {
      team_id: teamId,
      team_name: teamName,
      college,
      department,
      year,
      registered_events: selectedEventIds,
      members: formattedMembers,
      utr_number: null,
      submitted_amount: null,
      expected_amount: expectedAmount,
      payment_status: 'AWAITING_PAYMENT',
    };

    const [okP, resP] = await safeSupabasePost(
      `${SUPABASE_URL}/rest/v1/pending_registrations`,
      headers,
      pendingRow
    );
    if (!okP) {
      const errText = resP && typeof resP === 'object' ? resP.text || '' : String(resP);
      if (errText.toLowerCase().includes('row-level security') || errText.includes('42501')) {
        return {
          success: false,
          error_code: 'RLS_POLICY_ERROR',
          message:
            'Database write blocked by Row Level Security (RLS). Please ensure 002_pending_registrations.sql was run in Supabase SQL Editor.',
        };
      }
      saveLocalPayment(teamId, pendingRow);
    }

    const emailRows = formattedMembers.map((m) => ({
      email: m.email.toLowerCase(),
      team_id: teamId,
    }));
    const [okE, resE] = await safeSupabasePost(
      `${SUPABASE_URL}/rest/v1/pending_registration_emails`,
      headers,
      emailRows,
      false
    );
    if (!okE && okP) {
      const errEText = JSON.stringify(resE);
      await fetch(`${SUPABASE_URL}/rest/v1/pending_registrations?team_id=eq.${enc(teamId)}`, {
        method: 'DELETE',
        headers,
      });
      if (
        errEText.toLowerCase().includes('unique') ||
        errEText.toLowerCase().includes('duplicate') ||
        errEText.includes('23505')
      ) {
        return {
          success: false,
          error_code: 'DUPLICATE_EMAIL',
          message: 'One or more email addresses are already registered in a pending registration.',
        };
      }
      return {
        success: false,
        error_code: 'REGISTRATION_FAILED',
        message: `Failed to reserve registration details: ${errEText}`,
      };
    }

    saveLocalPayment(teamId, pendingRow);

    return {
      success: true,
      team_id: teamId,
      team_name: teamName,
      members: formattedMembers,
      registered_events: selectedEventIds,
      expected_amount: expectedAmount,
      payment_status: 'AWAITING_PAYMENT',
    };
  } catch (e) {
    console.log(`[Registration Controller Error] ${e?.message || e}`);
    return {
      success: false,
      error_code: 'INTERNAL_SERVER_ERROR',
      message: `Server encountered an unexpected error: ${e?.message || e}`,
    };
  }
}
