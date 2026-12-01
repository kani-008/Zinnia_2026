/**
 * Zinnia 2026 — Admin Panel Controller
 */

import * as svc from '../services/adminPanelService.js';
import * as auditService from '../services/auditService.js';
import * as exportService from '../services/exportService.js';
import * as drive from '../services/driveStorage.js';
import * as eventsSvc from '../services/eventRegistrationService.js';
import { Zin26Error } from '../services/zin26Db.js';

export function _fail(res, e) {
  if (e instanceof Zin26Error) {
    const raw = e.message || '';
    if (
      raw.includes('PGRST205') ||
      raw.includes('PGRST202') ||
      raw.includes('Could not find the function')
    ) {
      const m =
        /Could not find the (?:table|view) '([^']+)'/.exec(raw) ||
        /Could not find the function ([a-z0-9_.]+)/.exec(raw) ||
        /^\w+ ([a-z0-9_]+) failed/.exec(raw);
      const missing = m ? ` (${m[1]} is missing)` : '';
      return res.status(503).json({
        success: false,
        error_code: 'MIGRATION_MISSING',
        message:
          `This screen's database views have not been created yet${missing}. ` +
          'Check that the zin26 schema is exposed in Supabase (Settings -> API -> Exposed schemas), ' +
          'then reload.',
      });
    }
    return res.status(e.status).json({
      success: false,
      error_code: e.code,
      message: e.message,
    });
  }
  console.log(`[AdminPanel] unhandled: ${e?.name || 'Error'}: ${e?.message || e}`);
  return res.status(500).json({
    success: false,
    error_code: 'INTERNAL_ERROR',
    message: 'Something went wrong. Please try again.',
  });
}

function bodyOf(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

export class AdminPanelController {
  static async me(req, res) {
    return res.status(200).json({ success: true, user: req.admin });
  }

  static async dashboard(req, res) {
    try {
      const mode = String(req.query.mode || 'registration');
      return res.status(200).json(await svc.dashboard(mode, req.admin));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async listEvents(req, res) {
    try {
      return res.status(200).json(await svc.listEvents(req.admin));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async patchEvent(req, res) {
    try {
      const body = bodyOf(req);
      const result = await svc.setCapacity(req.params.code, {
        capacity: 'capacity' in body ? body.capacity : '__unset__',
        reg_closes_at: 'reg_closes_at' in body ? body.reg_closes_at : '__unset__',
        capacity_unit: body.capacity_unit ?? null,
      });
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async closeEvent(req, res) {
    try {
      const body = bodyOf(req);
      const result = await svc.setOpen(req.params.code, false, {
        reason: body.reason || '',
      });
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async openEvent(req, res) {
    try {
      const body = bodyOf(req);
      const result = await svc.setOpen(req.params.code, true, {
        reason: body.reason || '',
        acknowledge_overfill: Boolean(body.acknowledge_overfill),
      });
      return res.status(result.success ? 200 : 409).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async eventRoster(req, res) {
    try {
      const result = await svc.eventRoster(req.params.code, req.admin);
      return res.status(result.success ? 200 : 403).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async payments(req, res) {
    try {
      const result = await svc.paymentsQueue({
        status: String(req.query.status || 'PENDING'),
        q: String(req.query.q || ''),
        flag: String(req.query.flag || ''),
        page: Number.parseInt(req.query.page || '1', 10) || 1,
        page_size: Number.parseInt(req.query.page_size || '0', 10) || svc.QUEUE_PAGE_SIZE,
      });
      return res.status(200).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async paymentDetail(req, res) {
    try {
      const result = await svc.paymentDetail(req.params.user_id);
      return res.status(result.success ? 200 : 404).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async paymentScreenshot(req, res) {
    try {
      const result = await svc.screenshotUrl(req.params.user_id);
      return res.status(result.success ? 200 : 404).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async paymentProof(req, res) {
    const fileId = drive.openProxyToken(String(req.query.t || '').trim());
    if (!fileId) {
      res.set('X-Proof-Error', 'TOKEN_EXPIRED');
      return res.status(403).type('text/plain').send('proof link expired');
    }

    const etag = `"${fileId}"`;
    if (req.get('If-None-Match') === etag) {
      res.set({
        ETag: etag,
        'Cache-Control': 'private, max-age=240',
      });
      return res.status(304).end();
    }

    let data;
    let mime;
    try {
      [data, mime] = await drive.fetchFile(fileId);
    } catch (e) {
      console.log(`[proof] Drive fetch failed for ${fileId}: ${e?.name || 'Error'}: ${e?.message || e}`);
      res.set('X-Proof-Error', 'UPSTREAM_UNAVAILABLE');
      return res.status(502).type('text/plain').send('proof unavailable');
    }

    res.set({
      'Cache-Control': 'private, max-age=240',
      ETag: etag,
      'Content-Length': String(data.length),
    });
    return res.status(200).type(mime).send(data);
  }

  static async approvePayment(req, res) {
    try {
      const result = await svc.reviewPayment(req.params.user_id, true);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async rejectPayment(req, res) {
    try {
      const body = bodyOf(req);
      const reason = String(body.reason || '').trim();
      if (!reason) {
        return res.status(400).json({
          success: false,
          error_code: 'REASON_REQUIRED',
          message: 'A reason is required - it is sent to the participant.',
        });
      }
      const result = await svc.reviewPayment(req.params.user_id, false, { reason });
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async bypassPayment(req, res) {
    try {
      const body = bodyOf(req);
      const reason = String(body.reason || '').trim();
      if (!reason) {
        return res.status(400).json({
          success: false,
          error_code: 'REASON_REQUIRED',
          message:
            'Say how this payment was received - it is the record that it was not bank-verified.',
        });
      }
      const result = await svc.reviewPayment(req.params.user_id, true, {
        reason,
        bypass: true,
      });
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async resendPass(req, res) {
    try {
      const result = await svc.resendPass(req.params.user_id);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async reopenLineup(req, res) {
    try {
      const body = bodyOf(req);
      const reason =
        String(body.reason || '')
          .trim()
          .slice(0, 300) || 'Pressed Confirm my events by mistake';
      const result = await eventsSvc.reopenLineup(req.params.user_id, reason);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async bulkApprove(req, res) {
    try {
      const body = bodyOf(req);
      const result = await svc.bulkApprove(body.user_ids || []);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async exportPreview(req, res) {
    try {
      const body = bodyOf(req);
      const result = await exportService.preview(
        body.sheets || [],
        body.filters || {},
        req.admin
      );
      return res.status(200).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async syncRows(req, res) {
    try {
      const raw = String(req.query.sheets || '').trim();
      const sheets = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const result = await exportService.syncPayload(
        sheets.length > 0 ? sheets : null,
        req.admin
      );
      return res.status(200).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async exportWorkbook(req, res) {
    try {
      const body = bodyOf(req);
      const [buf, filename] = await exportService.buildWorkbook(
        body.sheets || ['participants'],
        body.filters || {},
        req.admin,
        body.event || ''
      );
      res.set({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      return res.status(200).send(buf);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async exportEvent(req, res) {
    try {
      const admin = req.admin || {};
      const code = req.params.code;
      if (
        String(admin.role || '').toUpperCase() === 'EVENT_COORDINATOR' &&
        !(admin.allowed_events || []).includes(code)
      ) {
        return res.status(403).json({
          success: false,
          error_code: 'FORBIDDEN',
          message: 'You are not a coordinator for this event.',
        });
      }
      const [buf, filename] = await exportService.buildWorkbook(['events'], {}, admin, code);
      res.set({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      return res.status(200).send(buf);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async getSettings(req, res) {
    void req;
    try {
      return res.status(200).json(await svc.getSettings());
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async patchSettings(req, res) {
    try {
      const body = bodyOf(req);
      const result = await svc.updateSettings(body.settings || body);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async audit(req, res) {
    try {
      return res.status(200).json({
        success: true,
        entries: await auditService.recent(
          Number.parseInt(req.query.limit || '50', 10) || 50,
          Number.parseInt(req.query.offset || '0', 10) || 0
        ),
      });
    } catch (e) {
      return _fail(res, e);
    }
  }
}
