/**
 * Production Express Application Entry Point for Zinnia 2026.
 * Configures CORS, request context, middleware, modular route routers, and launches server.
 */

import './config/env.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';

import { runWithRequestContext } from './config/requestContext.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import passportRoutes from './routes/passportRoutes.js';
import registrationRoutes from './routes/registrationRoutes.js';
import participantRoutes from './routes/participantRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import { zin26Available } from './services/zin26Db.js';

export async function checkDbConnection() {
  const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '';

  if (
    !supabaseUrl ||
    supabaseUrl.toLowerCase().includes('your_project') ||
    supabaseUrl.toLowerCase().includes('your-project')
  ) {
    console.log('[DB Error] Database connection failed: Placeholder SUPABASE_URL configured in .env');
    return;
  }

  if (!supabaseKey || supabaseKey.toLowerCase().includes('your_supabase')) {
    console.log('[DB Error] Database connection failed: Placeholder SUPABASE_ANON_KEY configured in .env');
    return;
  }

  try {
    const r = await fetch(`${supabaseUrl}/rest/v1/events?select=count`, {
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
        'Accept-Profile': 'zin26',
      },
      signal: AbortSignal.timeout(5000),
    });
    if (r.status === 200) {
      console.log(`[DB] Database connected successfully! (${supabaseUrl})`);
    } else if (r.status === 401) {
      console.log(
        '[DB Error] Database connection failed: RLS Policy / Unauthorized. Please check table permissions.'
      );
    } else {
      const text = await r.text();
      console.log(`[DB Error] Database connection failed: HTTP ${r.status} (${text.slice(0, 150)})`);
    }
  } catch (e) {
    console.log(
      `[DB Error] Database connection failed: ${e?.name || 'Error'} - ${e?.message || e}`
    );
  }
}

export async function checkZin26Schema() {
  try {
    const [ok, detail] = await zin26Available();
    if (ok) {
      console.log('[zin26] New-model schema reachable.');
      return;
    }
    console.log(`[zin26 Error] New-model schema NOT reachable: ${detail}`);
    console.log('[zin26 Error] Participant routes (/api/participant/*) will fail until this is fixed.');
  } catch (e) {
    console.log(`[zin26] Schema check skipped: ${e?.name || 'Error'} - ${e?.message || e}`);
  }
}

export function checkPublicUrl() {
  const base = (process.env.APP_BASE_URL || '').trim();
  if (!base) {
    console.log(
      '[!] APP_BASE_URL is NOT SET. Emailed links will point at ' +
        'http://localhost:5173 and will not work for participants.'
    );
  } else if (base.includes('localhost') || base.includes('127.0.0.1')) {
    console.log(
      `[!] APP_BASE_URL is ${base} — fine for local work, but if this ` +
        'process sends real participant email those links are dead. ' +
        'Set it to the public site URL.'
    );
  } else {
    console.log(`[URL] Participant links will point at ${base}`);
  }
}

export function createApp() {
  const app = express();
  app.set('trust proxy', true);

  const corsOrigins = (process.env.CORS_ORIGINS || '*')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    '/api',
    cors({
      origin: corsOrigins.length === 1 && corsOrigins[0] === '*' ? '*' : corsOrigins,
    })
  );

  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Bind AsyncLocalStorage request context for audit logging and request-scoped caches.
  app.use((req, res, next) => {
    runWithRequestContext(req, () => next());
  });

  app.use(passportRoutes);
  app.use(registrationRoutes);
  app.use(participantRoutes);
  app.use(paymentRoutes);
  app.use(adminRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const port = Number.parseInt(process.env.PORT || '5000', 10);
  const host = process.env.HOST || '127.0.0.1';

  await checkDbConnection();
  checkPublicUrl();
  await checkZin26Schema();

  app.listen(port, host, () => {
    console.log(`[*] Starting Zinnia 2026 Consolidated Express Server on http://${host}:${port}`);
  });
}

export default app;
