/**
 * Zinnia 2026 — Passport & Check-in Controller
 */

import {
  generateQrImageBytes,
  lookupMember,
  processEntryCheckin,
  processEventCheckin,
  processFoodCheckin,
  triggerPassportDispatch,
  updateDispatchStatus,
} from '../services/passportService.js';

export class PassportController {
  static async lookupPassport(req, res) {
    const q = String(req.query.token || req.query.id || req.query.q || '');
    if (!q) {
      return res.status(400).json({ success: false, reason: 'No identifier provided.' });
    }
    const [member, team] = await lookupMember(q);
    if (!member) {
      return res.status(404).json({ success: false, reason: `No record found for '${q}'.` });
    }
    return res.status(200).json({ success: true, member, team });
  }

  static async checkinEntry(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const tokenOrId = data.passport_token || data.id || data.token || '';
    const adminUser = req.admin || null;
    const scannedBy = adminUser?.name || data.scanned_by || 'Gate Reception Desk';
    const location = data.location || 'Main Campus Gate';

    if (!tokenOrId) {
      return res
        .status(400)
        .json({ success: false, reason: 'Missing passport_token or id in request body.' });
    }

    const result = await processEntryCheckin({
      token_or_id: tokenOrId,
      scanned_by: scannedBy,
      location,
    });
    return res.status(result.success ? 200 : 400).json(result);
  }

  static async checkinEvent(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const tokenOrId = data.passport_token || data.id || data.token || '';
    const eventId = data.event_id || '';
    const adminUser = req.admin || null;
    const scannedBy = adminUser?.name || data.scanned_by || 'Event Coordinator';
    const location = data.location || 'Event Room';

    if (!tokenOrId || !eventId) {
      return res
        .status(400)
        .json({ success: false, reason: 'Missing passport_token (or id) or event_id.' });
    }

    const result = await processEventCheckin({
      token_or_id: tokenOrId,
      event_id: eventId,
      scanned_by: scannedBy,
      location,
      admin_user: adminUser,
    });
    return res.status(result.success ? 200 : 400).json(result);
  }

  static async checkinFood(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const tokenOrId = data.passport_token || data.id || data.token || '';
    const adminUser = req.admin || null;
    const scannedBy = adminUser?.name || data.scanned_by || 'Dining Staff';
    const location = data.location || 'Dining Hall';

    if (!tokenOrId) {
      return res
        .status(400)
        .json({ success: false, reason: 'Missing passport_token or id in request body.' });
    }

    const result = await processFoodCheckin({
      token_or_id: tokenOrId,
      scanned_by: scannedBy,
      location,
    });
    return res.status(result.success ? 200 : 400).json(result);
  }

  static async dispatchWebhook(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const teamId = data.team_id;
    const hostUrl = `${req.protocol}://${req.get('host')}`;
    const appBaseUrl = data.app_base_url || hostUrl;
    if (!teamId) {
      return res.status(400).json({ success: false, error: 'Missing team_id.' });
    }
    const result = await triggerPassportDispatch(teamId, appBaseUrl);
    return res.status(200).json(result);
  }

  static async dispatchCallback(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const memberId = data.member_id;
    const status = String(data.status || 'SENT').toUpperCase();
    const channel = data.channel || 'WHATSAPP';
    const providerRef = data.provider_ref ?? null;
    const errorMessage = data.error_message ?? null;

    if (!memberId) {
      return res.status(400).json({ success: false, error: 'Missing member_id.' });
    }

    const result = await updateDispatchStatus({
      member_id: memberId,
      status,
      channel,
      provider_ref: providerRef,
      error_message: errorMessage,
    });
    return res.status(200).json(result);
  }

  static async dispatchResend(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const memberId = data.member_id || data.id || data.email;
    if (!memberId) {
      return res.status(400).json({ success: false, error: 'Missing member_id or email.' });
    }

    const [member] = await lookupMember(memberId);
    if (!member) {
      return res.status(404).json({ success: false, error: `Member '${memberId}' not found.` });
    }

    const teamId = member.team_id || '';
    const result = await triggerPassportDispatch(teamId);
    return res.status(200).json({
      success: true,
      message: `Pass re-dispatched for ${member.name}`,
      details: result,
    });
  }

  static async serveQrImage(req, res) {
    const tokenOrId = req.params.token_or_id;
    if (!tokenOrId) {
      return res.status(400).json({ error: 'Missing token or ID' });
    }
    const pngBytes = await generateQrImageBytes(tokenOrId);
    if (!pngBytes) {
      return res.status(500).json({ error: 'Failed to generate QR' });
    }
    return res.status(200).type('image/png').send(pngBytes);
  }

  static async sendPassportEmail(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    let teamId = data.team_id;
    const memberId = data.member_id || data.email || data.token;

    if (memberId) {
      const [member] = await lookupMember(memberId);
      if (!member) {
        return res
          .status(404)
          .json({ success: false, error: `Participant '${memberId}' not found.` });
      }
      teamId = member.team_id || '';
    }

    if (!teamId) {
      return res.status(400).json({
        success: false,
        error: 'Must provide team_id, member_id, email, or token.',
      });
    }

    const result = await triggerPassportDispatch(teamId);
    return res.status(200).json(result);
  }
}
