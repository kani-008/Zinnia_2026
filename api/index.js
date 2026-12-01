/**
 * Vercel serverless entrypoint for the Node.js Express API.
 */

import '../backend/config/env.js';

function diagnosticHandler(detail) {
  return (req, res) => {
    void req;
    res.status(503).json({
      success: false,
      error_code: 'STARTUP_FAILED',
      message:
        'The API could not start. This is almost always a missing ' +
        'environment variable in the deployment: AUTH_SECRET_KEY, ' +
        'QR_SIGNING_SECRET, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY ' +
        'are all required, and the project must be redeployed after ' +
        'adding them.',
      detail,
    });
  };
}

let handler;
try {
  const mod = await import('../backend/app.js');
  handler = mod.app;
} catch (err) {
  const detail = `${err?.name || 'Error'}: ${err?.message || err}`;
  console.log(`[api/index] startup failed: ${detail}`);
  handler = diagnosticHandler(detail);
}

export default handler;
