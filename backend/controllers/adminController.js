/**
 * Zinnia 2026 — Admin Controller Layer (legacy + login)
 */

import { SUPABASE_URL, getHeaders } from '../config/supabase.js';
import { authenticateAdmin } from '../services/authService.js';
import {
  processEntryCheckin,
  processEventCheckin,
  processFoodCheckin,
} from '../services/passportService.js';
import * as zdb from '../services/zin26Db.js';
import * as proofReference from '../services/proofReference.js';
import {
  getPendingPaymentsService,
  verifyPaymentByTreasurer,
} from '../services/paymentService.js';
import { treasurerReviewPayment } from '../services/participantService.js';

export class AdminController {
  static async login(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const usernameOrEmail = data.username || data.email || '';
    const password = data.password || '';
    const result = await authenticateAdmin(usernameOrEmail, password);
    return res.status(result.success ? 200 : 401).json(result);
  }

  static async getStats(req, res) {
    void req;
    const headers = getHeaders();
    try {
      const [teamsR, membersR, attendanceR, paymentsR] = await Promise.all([
        fetch(`${SUPABASE_URL}/rest/v1/teams?select=*`, { headers, signal: AbortSignal.timeout(5000) }),
        fetch(`${SUPABASE_URL}/rest/v1/team_members?select=*`, { headers, signal: AbortSignal.timeout(5000) }),
        fetch(`${SUPABASE_URL}/rest/v1/attendance?select=*`, { headers, signal: AbortSignal.timeout(5000) }),
        fetch(`${SUPABASE_URL}/rest/v1/team_payments?select=*`, { headers, signal: AbortSignal.timeout(5000) }),
      ]);

      const teams = teamsR.status === 200 ? await teamsR.json() : [];
      const members = membersR.status === 200 ? await membersR.json() : [];
      const attendance = attendanceR.status === 200 ? await attendanceR.json() : [];
      const payments = paymentsR.status === 200 ? await paymentsR.json() : [];

      const tList = Array.isArray(teams) ? teams : [];
      const mList = Array.isArray(members) ? members : [];
      const aList = Array.isArray(attendance) ? attendance : [];
      const pList = Array.isArray(payments) ? payments : [];

      const entryScans = aList.filter((a) => a.checkin_type === 'ENTRY');
      const foodScans = mList.filter((m) => m.food_collected);
      const verifiedPayments = pList.filter((p) => p.payment_status === 'VERIFIED');
      const totalRevenue = verifiedPayments.reduce(
        (acc, p) => acc + Number(p.submitted_amount || p.expected_amount || 0),
        0
      );

      return res.status(200).json({
        success: true,
        stats: {
          total_teams: tList.length,
          total_participants: mList.length,
          entry_checked_in: entryScans.length,
          food_claimed: foodScans.length,
          pending_payments: pList.filter((p) => p.payment_status === 'PENDING_VERIFICATION').length,
          verified_payments: verifiedPayments.length,
          total_revenue: totalRevenue,
        },
      });
    } catch (e) {
      return res.status(500).json({ success: false, error: String(e?.message || e) });
    }
  }

  static async getPayments(req, res) {
    const statusFilter = String(req.query.status || '').toUpperCase();

    if (String(req.query.model || '').toLowerCase() === 'participant') {
      let q =
        'select=id,user_id,amount,txn_ref,status,reject_reason,screenshot_url,approved_at,approved_by,created_at&order=created_at.desc';
      if (['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter)) {
        q += `&status=eq.${statusFilter}`;
      }
      const rows = (await zdb.select('payments', q)).filter((r) => r.txn_ref);
      const ids = [...new Set(rows.map((r) => r.user_id))];
      let people = {};
      if (ids.length > 0) {
        const pRows = await zdb.select(
          'participants',
          `select=user_id,name,email,phone,college,master_qr_token,payment_status&user_id=in.(${ids.join(',')})`
        );
        people = Object.fromEntries(pRows.map((p) => [p.user_id, p]));
      }

      const out = await Promise.all(
        rows.map(async (r) => {
          const p = people[r.user_id] || {};
          const proof = await proofReference.resolve(r.screenshot_url || '');
          return {
            ...r,
            name: p.name,
            email: p.email,
            phone: p.phone,
            college: p.college,
            registration_id: p.master_qr_token,
            screenshot_signed_url: proof.success ? proof.url : null,
          };
        })
      );
      return res.status(200).json({ success: true, model: 'participant', payments: out });
    }

    const pendingData = await getPendingPaymentsService();
    const pendingList = pendingData.payments || [];

    if (['PENDING_VERIFICATION', 'AWAITING_PAYMENT', 'REJECTED'].includes(statusFilter)) {
      const filtered = pendingList.filter((p) => p.payment_status === statusFilter);
      return res.status(200).json({ success: true, payments: filtered });
    }

    const headers = getHeaders();
    let verifiedList = [];
    try {
      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/team_payments?payment_status=eq.VERIFIED&select=*,teams(*)`,
        { headers, signal: AbortSignal.timeout(6000) }
      );
      if (r.status === 200) {
        const j = await r.json();
        if (Array.isArray(j)) verifiedList = j;
      }
    } catch {
      verifiedList = [];
    }

    if (statusFilter === 'VERIFIED') {
      return res.status(200).json({ success: true, payments: verifiedList });
    }

    return res.status(200).json({ success: true, payments: [...pendingList, ...verifiedList] });
  }

  static async verifyPaymentEndpoint(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const teamId = data.team_id;
    const adminUser = req.admin || null;
    const adminName = adminUser?.name || data.admin_name || 'Treasurer';

    if (data.user_id || data.registration_id || data.payment_id) {
      const result = await treasurerReviewPayment({
        user_id: String(data.user_id || ''),
        registration_id: String(data.registration_id || ''),
        payment_id: String(data.payment_id || ''),
        action: 'APPROVE',
        admin_name: adminName,
        admin_id: String(adminUser?.id || adminUser?.admin_id || adminUser?.sub || ''),
      });
      return res.status(result.success ? 200 : 400).json(result);
    }

    if (!teamId) {
      return res.status(400).json({ success: false, error: 'Missing team_id parameter.' });
    }

    const result = await verifyPaymentByTreasurer(teamId, 'VERIFY', '', adminName);
    return res.status(result.success ? 200 : 400).json(result);
  }

  static async rejectPaymentEndpoint(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const teamId = data.team_id;
    const reason =
      data.reason || data.rejection_reason || 'Payment verification rejected by treasurer.';
    const adminUser = req.admin || null;
    const adminName = adminUser?.name || data.admin_name || 'Treasurer';

    if (data.user_id || data.registration_id || data.payment_id) {
      const result = await treasurerReviewPayment({
        user_id: String(data.user_id || ''),
        registration_id: String(data.registration_id || ''),
        payment_id: String(data.payment_id || ''),
        action: 'REJECT',
        reason,
        admin_name: adminName,
      });
      return res.status(result.success ? 200 : 400).json(result);
    }

    if (!teamId) {
      return res.status(400).json({ success: false, error: 'Missing team_id parameter.' });
    }

    const result = await verifyPaymentByTreasurer(teamId, 'REJECT', reason, adminName);
    return res.status(result.success ? 200 : 400).json(result);
  }

  static async checkinEntry(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const token = data.token || data.passport_token || data.id || '';
    const adminUser = req.admin || null;
    const scannedBy = adminUser?.name || data.scanned_by || 'Gate Reception Desk';
    const location = data.location || 'Main Campus Gate';

    const result = await processEntryCheckin({
      scan_input: token,
      scanned_by: scannedBy,
      location,
    });
    return res.status(result.success ? 200 : 400).json(result);
  }

  static async checkinEvent(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const token = data.token || data.passport_token || data.id || '';
    const eventId = data.event_id || '';
    const adminUser = req.admin || null;
    const scannedBy = adminUser?.name || data.scanned_by || 'Event Coordinator';
    const location = data.location || 'Event Venue';

    const result = await processEventCheckin({
      scan_input: token,
      event_id: eventId,
      scanned_by: scannedBy,
      location,
      admin_user: adminUser,
    });
    return res.status(result.success ? 200 : 400).json(result);
  }

  static async checkinFood(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const token = data.token || data.passport_token || data.id || '';
    const adminUser = req.admin || null;
    const scannedBy = adminUser?.name || data.scanned_by || 'Dining Staff';
    const location = data.location || 'Dining Counter A';

    const result = await processFoodCheckin({
      scan_input: token,
      scanned_by: scannedBy,
      location,
    });
    return res.status(result.success ? 200 : 400).json(result);
  }
}
