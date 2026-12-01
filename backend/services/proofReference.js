/**
 * One resolver for zin26.payments.screenshot_url.
 */

import * as db from './zin26Db.js';
import * as drive from './driveStorage.js';

export const PROOF_TTL_SECONDS = 600;

function driveUrl(fileId, ttl) {
  if (!drive.isConfigured()) {
    return {
      success: false,
      error_code: 'PROOF_BACKEND_UNAVAILABLE',
      message:
        'The proof store is not configured on this server - the ' +
        'image cannot be shown here. Check the Drive credentials.',
    };
  }

  return {
    success: true,
    url: `/api/admin/payment-proof?t=${drive.proxyToken(fileId, ttl)}`,
    expires_in: ttl,
    backend: 'drive',
    file_id: fileId,
    external_url: `https://drive.google.com/file/d/${fileId}/view`,
  };
}

export async function resolve(stored, { ttl = PROOF_TTL_SECONDS } = {}) {
  const val = (stored || '').trim();
  if (!val) {
    return {
      success: false,
      error_code: 'NO_SCREENSHOT',
      message: 'No payment screenshot was submitted.',
    };
  }

  if (drive.isDriveRef(val)) {
    return driveUrl(drive.fileIdOf(val), ttl);
  }

  if (val.startsWith('http://') || val.startsWith('https://')) {
    const fileId = drive.fileIdFromUrl(val);
    if (fileId) {
      return driveUrl(fileId, ttl);
    }
    return {
      success: true,
      url: val,
      expires_in: 0,
      backend: 'url',
      external_url: val,
    };
  }

  const signed = await db.signFileUrl(val, ttl);
  if (!signed) {
    return {
      success: false,
      error_code: 'SIGN_FAILED',
      message:
        'The screenshot could not be opened from storage. ' +
        'Ask the participant to upload it again if it does not come back.',
    };
  }
  return {
    success: true,
    url: signed,
    expires_in: ttl,
    backend: 'supabase',
  };
}
