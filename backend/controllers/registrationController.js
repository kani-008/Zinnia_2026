/**
 * Zinnia 2026 — Legacy Registration Controller
 */

import { registerTeamService } from '../services/registrationService.js';

export class RegistrationController {
  static async register(req, res) {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    console.log('\n[Backend API] 📥 POST /api/register received');
    if (!data || Array.isArray(data) || Object.keys(data).length === 0) {
      console.log('[Backend API] ❌ POST /api/register -> HTTP 400 | Invalid JSON body.');
      return res.status(400).json({
        success: false,
        error_code: 'INVALID_BODY',
        message: 'Invalid JSON body.',
      });
    }

    try {
      const result = await registerTeamService(data);
      let statusCode;
      if (result.success) statusCode = 200;
      else if (result.error_code === 'DUPLICATE_EMAIL') statusCode = 409;
      else if (result.error_code === 'VALIDATION_ERROR') statusCode = 422;
      else statusCode = 400;

      console.log(`[Backend API] 📤 POST /api/register -> HTTP ${statusCode}`);
      return res.status(statusCode).json(result);
    } catch (e) {
      console.log(`[Backend API Error] ❌ POST /api/register -> HTTP 500 | Exception: ${e}`);
      return res.status(500).json({
        success: false,
        error_code: 'REGISTRATION_ERROR',
        message: `Server encountered an error processing registration: ${e?.message || e}`,
      });
    }
  }
}
