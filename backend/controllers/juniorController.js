/**
 * Zinnia 2026 — Junior invites controller (super admin only).
 */

import { _fail } from './adminPanelController.js';
import * as svc from '../services/juniorService.js';

const _STATUS = {
  BAD_SHEET: 400,
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  LUNCH_TAKEN: 409,
  BUSY: 409,
  ALREADY_SENT: 409,
  EMAIL_FAILED: 502,
};

function respond(res, result) {
  if (result.success) return res.status(200).json(result);
  return res.status(_STATUS[result.error_code] || 400).json(result);
}

export class JuniorController {
  static async preview(req, res) {
    try {
      const upload = req.file;
      if (!upload || !upload.originalname) {
        return respond(
          res,
          svc._fail('BAD_SHEET', "Choose the juniors' sheet (.xlsx or .csv).")
        );
      }
      return respond(res, await svc.preview(upload.originalname, upload.buffer));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async add(req, res) {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      return respond(res, await svc.add(body.rows, req.admin || {}));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async listing(req, res) {
    void req;
    try {
      return respond(res, await svc.listing());
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async send(req, res) {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      return respond(
        res,
        await svc.send(req.params.junior_id, req.admin || {}, {
          resend: body.resend === true,
        })
      );
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async remove(req, res) {
    try {
      return respond(res, await svc.remove(req.params.junior_id, req.admin || {}));
    } catch (e) {
      return _fail(res, e);
    }
  }
}
