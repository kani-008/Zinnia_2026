/**
 * Zinnia 2026 — On-spot Registration Desk Controller
 */

import { _fail } from './adminPanelController.js';
import * as panel from '../services/adminPanelService.js';
import * as svc from '../services/spotRegistrationService.js';

const _STATUS = {
  NOT_FOUND: 404,
  DUPLICATE_EMAIL: 409,
  DUPLICATE_UTR: 409,
  ALREADY_REGISTERED: 409,
  EVENT_FULL: 409,
  EVENT_INACTIVE: 409,
  CONFIRMATION_REQUIRED: 409,
  NOT_CAPTAIN: 403,
  PAYEE_NOT_CONFIGURED: 503,
  NOT_APPROVED: 409,
  EMAIL_FAILED: 502,
  NOT_DESK_REGISTRATION: 403,
};

function respond(res, result) {
  if (result.success) return res.status(200).json(result);
  return res.status(_STATUS[result.error_code] || 400).json(result);
}

function bodyOf(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

export class SpotRegistrationController {
  static async registerParticipant(req, res) {
    try {
      return respond(res, await svc.registerParticipant(bodyOf(req), req.admin || {}));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async search(req, res) {
    try {
      return respond(res, await svc.search(String(req.query.q || ''), req.admin || {}));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async person(req, res) {
    try {
      return respond(res, await svc.personDetail(req.params.user_id, req.admin || {}));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async summary(req, res) {
    try {
      return respond(res, await panel.spotSummary(req.admin || {}));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async sendPass(req, res) {
    try {
      return respond(res, await svc.sendPass(req.params.user_id));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async payee(req, res) {
    try {
      return respond(res, svc.deskPayee(req.admin || {}));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async checkEmail(req, res) {
    try {
      return respond(res, await svc.checkEmail(String(req.query.email || '')));
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async checkMember(req, res) {
    try {
      return respond(
        res,
        await svc.checkMember(String(req.query.user_id || ''), String(req.query.event || ''))
      );
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async registerEvent(req, res) {
    try {
      const body = bodyOf(req);
      return respond(
        res,
        await svc.registerEvent(
          body.user_id || '',
          body.event_code || '',
          Boolean(body.confirm_warnings)
        )
      );
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async createTeam(req, res) {
    try {
      const body = bodyOf(req);
      const members = Array.isArray(body.member_user_ids) ? body.member_user_ids : [];
      return respond(
        res,
        await svc.createTeam(body.event_code || '', body.team_name || '', members, {
          topic: body.topic || '',
          confirm_warnings: Boolean(body.confirm_warnings),
        })
      );
    } catch (e) {
      return _fail(res, e);
    }
  }

  static async cancelEvent(req, res) {
    try {
      const body = bodyOf(req);
      return respond(
        res,
        await svc.cancelEvent(body.user_id || '', body.event_code || '', req.admin || {})
      );
    } catch (e) {
      return _fail(res, e);
    }
  }
}
