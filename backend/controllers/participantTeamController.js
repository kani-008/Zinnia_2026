/**
 * Zinnia 2026 — Phase 5: team event controllers (doc §4.3).
 */

import { _guard } from './participantController.js';
import * as teamService from '../services/teamService.js';

const _STATUS = {
  VALIDATION_ERROR: 422,
  INVALID_USER_ID: 422,
  NOT_FOUND: 404,
  TEAM_CANCELLED: 410,
  NOT_CAPTAIN: 403,
  ALREADY_RESPONDED: 409,
  ALREADY_ACCEPTED: 409,
  DUPLICATE_MEMBER: 409,
  STILL_WAITING: 409,
  TEAM_NOT_READY: 409,
  CONFIRMATION_REQUIRED: 409,
  CANNOT_SWAP_CAPTAIN: 409,
};

function respond(res, result, endpoint) {
  const status = result.success ? 200 : _STATUS[result.error_code] || 400;
  console.log(`[Backend API] ${endpoint} -> HTTP ${status} | ${result.error_code || 'OK'}`);
  return res.status(status).json(result);
}

function bodyOf(req) {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
}

export class ParticipantTeamController {
  static async lookup(req, res) {
    const endpoint = 'GET /api/participant/teams/lookup';
    return _guard(res, endpoint, async () =>
      respond(
        res,
        await teamService.lookupTeammate(
          req.participantUserId,
          String(req.query.user_id || ''),
          String(req.query.event_code || '').trim().toUpperCase()
        ),
        endpoint
      )
    );
  }

  static async create(req, res) {
    const endpoint = 'POST /api/participant/teams/create';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      respond(
        res,
        await teamService.createTeam(
          req.participantUserId,
          String(data.event_code || '').trim().toUpperCase(),
          String(data.team_name || ''),
          Array.isArray(data.member_user_ids) ? data.member_user_ids : [],
          Boolean(data.confirm_warnings),
          String(data.topic || '')
        ),
        endpoint
      )
    );
  }

  static async mine(req, res) {
    const endpoint = 'GET /api/participant/teams/mine';
    return _guard(res, endpoint, async () =>
      respond(res, await teamService.myTeams(req.participantUserId), endpoint)
    );
  }

  static async respond(req, res) {
    const endpoint = 'POST /api/participant/teams/respond';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      respond(
        res,
        await teamService.respondToInvite(
          req.participantUserId,
          String(data.team_id || ''),
          Boolean(data.accept)
        ),
        endpoint
      )
    );
  }

  static async swap(req, res) {
    const endpoint = 'POST /api/participant/teams/swap';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      respond(
        res,
        await teamService.swapMember(
          req.participantUserId,
          String(data.team_id || ''),
          String(data.out_user_id || ''),
          String(data.in_user_id || '')
        ),
        endpoint
      )
    );
  }

  static async cancel(req, res) {
    const endpoint = 'POST /api/participant/teams/cancel';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      respond(
        res,
        await teamService.cancelTeam(req.participantUserId, String(data.team_id || '')),
        endpoint
      )
    );
  }
}
