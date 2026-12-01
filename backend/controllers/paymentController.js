/**
 * Zinnia 2026 — Legacy Payment Controller
 */

import {
  getPaymentStatusService,
  getPendingPaymentsService,
  submitPaymentService,
  verifyPaymentByTreasurer,
} from '../services/paymentService.js';

export class PaymentController {
  static async getStatus(req, res) {
    const teamId = String(req.query.team_id || req.query.id || '');
    console.log(`\n[Backend API] 📥 GET /api/payment/status?team_id=${teamId}`);
    if (!teamId) {
      console.log('[Backend API] ❌ GET /api/payment/status -> HTTP 400 | Missing team_id');
      return res.status(400).json({
        success: false,
        error_code: 'TEAM_NOT_FOUND',
        message: 'Missing team_id parameter.',
      });
    }

    const result = await getPaymentStatusService(teamId);
    const statusCode = result.success ? 200 : 404;
    console.log(`[Backend API] 📤 GET /api/payment/status -> HTTP ${statusCode}`);
    return res.status(statusCode).json(result);
  }

  static async submitPayment(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const teamId = data.team_id;
    const utrNumber = data.utr_number;
    console.log('\n[Backend API] 📥 POST /api/payment/submit received');

    const parsed = Number.parseFloat(data.submitted_amount ?? 0);
    const submittedAmount = Number.isNaN(parsed) ? 0 : parsed;

    const result = await submitPaymentService(teamId, utrNumber, submittedAmount);
    const statusCode = result.success ? 200 : result.status_code || 400;
    console.log(`[Backend API] 📤 POST /api/payment/submit -> HTTP ${statusCode}`);
    return res.status(statusCode).json(result);
  }

  static async verifyPayment(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const teamId = data.team_id;
    const action = String(data.action ?? 'VERIFY').toUpperCase();
    const reason = data.reason || '';

    if (!teamId) {
      return res.status(400).json({ success: false, message: 'team_id is required.' });
    }

    if (action !== 'VERIFY' && action !== 'REJECT') {
      return res.status(400).json({
        success: false,
        error_code: 'INVALID_ACTION',
        message: `Unsupported action '${action}'. Must be 'VERIFY' or 'REJECT'.`,
      });
    }

    if (action === 'REJECT' && !String(reason).trim()) {
      return res.status(400).json({
        success: false,
        error_code: 'REASON_REQUIRED',
        message: 'A rejection reason is required so the team knows what to correct.',
      });
    }

    const result = await verifyPaymentByTreasurer(teamId, action, reason);
    return res.status(result.success ? 200 : 400).json(result);
  }

  static async getPending(req, res) {
    void req;
    const result = await getPendingPaymentsService();
    return res.status(200).json(result);
  }
}
