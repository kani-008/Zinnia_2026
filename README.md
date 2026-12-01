# ZINNIA 2026

Official full-stack registration, ticketing, QR passport check-in, and operations platform for **ZINNIA 2026** — *CSE Department Symposium* (`24 September 2026`).

- **Live Website:** [https://zinnia-2026.tech](https://zinnia-2026.tech)
- **Contact Email:** `zinnia2026@gcee.ac.in`
- **License:** [MIT](./LICENSE)

---

## Key Features

- **Participant Registration & Verification**: Personal details intake, pending-token OTP email verification, UPI QR payment submission with screenshot proof upload, and UserID (`ZIN26-*`) login.
- **Event Catalog & Rules Engine**: Individual and team event registration enforcing pass capacity, deadlines, team size limits, time-block clashes, and 3-event pass limits identically on client and server.
- **Team Formation & Invites**: Team creation, invite acceptance/decline, captain swaps, and Topic submission for applicable events.
- **Signed QR Digital Passport**: HMAC-signed QR passes emailed via SMTP (`nodemailer`) for gate entry, per-event check-in, and food distribution.
- **Admin & Role-Based Desk Portal**: Role-scoped views for `SUPER_ADMIN`, `TREASURER`, `SPOT_DESK`, `EVENT_COORDINATOR`, `GATE_ADMIN`, and `FOOD_ADMIN` — payment approval/rejection queue, multi-UPI payee split, on-spot walk-in desk, event capacity controls, junior lunch pass CSV/XLSX bulk import, audit log, and multi-sheet `.xlsx` Excel export.
- **Google Workspace Integrations**: Optional Google Drive storage for payment proofs and Google Apps Script webhooks for leads capture & sheet sync.

---

## Tech Stack & Languages

| Layer | Technology / Language |
| --- | --- |
| **Frontend** | JavaScript (`ESM`), React 19 (`.jsx`), React Router v7, Tailwind CSS v4, Vite 8 |
| **Frontend Libraries** | `lucide-react`, `three`, `qrcode.react`, `html5-qrcode`, `canvas-confetti`, `xlsx`, `@supabase/supabase-js` |
| **Backend** | Node.js (`ESM` `.js`), Express 5, `multer`, `bcryptjs`, `nodemailer`, `qrcode`, `exceljs`, `cors`, `cookie-parser`, `dotenv`, `pg` |
| **Database** | **Supabase (PostgreSQL)** — `zin26` & `public` schemas via PostgREST REST/RPC APIs (`supabase/migrations/001`–`023`) |
| **File Storage** | Supabase Storage (`payment-proofs` bucket) & optional Google Drive OAuth2 storage |
| **Testing & Linting** | Node built-in test runner (`node --test`), ESLint 10 |
| **Deployment** | **Vercel** (static Vite frontend from `dist/` + `@vercel/node` Express serverless function at `api/index.js`) |

---

## Folder Structure

```text
zinnia_2026/
├── api/
│   └── index.js                      # Vercel serverless entrypoint wrapping Express app
├── backend/
│   ├── app.js                        # Express server setup, CORS, context middleware, health & DB startup checks
│   ├── config/
│   │   ├── env.js                    # Loads root and backend .env files
│   │   ├── requestContext.js         # AsyncLocalStorage request & admin context
│   │   └── supabase.js               # Supabase REST configuration and headers
│   ├── controllers/                  # Express route handlers (admin, participant, passport, payment, spot, juniors)
│   ├── middleware/                   # Admin JWT/role auth, participant JWT auth, rate limiter, error handler
│   ├── models/
│   │   └── schemas.js                # Domain payload models
│   ├── routes/                       # Express routers (/api/admin/*, /api/participant/*, /api/passport/*, etc.)
│   ├── services/                     # Business logic (rulesEngine, zin26Db, pendingRegistration, email, drive, export)
│   ├── tests/                        # Node test suites (leads, lineup reopen, payee split, juniors, spot desk)
│   ├── utils/
│   │   └── qrSigning.js              # HMAC-SHA256 QR payload signing helpers
│   └── test_acceptance_suite.test.js # Express HTTP/auth/rate-limit/QR acceptance tests
├── public/
│   └── maintenance.html              # Static maintenance page
├── scripts/
│   ├── applyMigration.js             # Apply SQL migrations to PostgreSQL
│   ├── createDeskLogins.js           # Provision SPOT_DESK admin accounts
│   ├── gdriveAuthorize.js            # Generate Google Drive OAuth refresh token
│   ├── genAdminHashes.js             # Generate bcrypt admin password hashes
│   ├── google-sheets-sync.gs         # Google Apps Script scheduled sheet sync
│   ├── leads-sheet.gs                # Google Apps Script registration lead webhook
│   ├── purge_stale_pending.sql       # Cleanup SQL for abandoned pending rows
│   └── reset_test_data.sql           # Reset SQL for test environments
├── src/
│   ├── main.jsx                      # React mount & SPA entrypoint
│   ├── App.jsx                       # Public & admin routes
│   ├── index.css                     # Tailwind CSS & custom theme styles
│   ├── admin/                        # Admin portal (auth, fetch wrapper, hooks, dashboard & desk pages)
│   ├── assets/                       # SVGs & graphics
│   ├── components/                   # Reusable UI, hero, layout, and event components
│   ├── config/                       # Static site settings, event catalog, and registration notes
│   ├── lib/                          # Participant API client, local draft store, client-side rules engine
│   ├── pages/                        # Public, participant portal, team, payment, and passport pages
│   ├── services/                     # Navigation helpers & legacy store compatibility layer
│   └── utils/                        # Date formatting, validation, QR & participant ID helpers
├── supabase/
│   └── migrations/                   # SQL schema migrations (001 through 023)
├── index.html                        # Root HTML shell
├── package.json                      # Dependencies and npm scripts
├── vite.config.js                    # Vite config, Tailwind plugin, and /api -> :5000 dev proxy
├── eslint.config.js                  # ESLint configuration for JS/JSX
├── vercel.json                       # Vercel build, serverless function config, and SPA/API rewrites
└── LICENSE                           # MIT License
```

---

## Database Architecture (Supabase / PostgreSQL)

Supabase hosts the PostgreSQL database (`zin26` schema + `public` tables) managed by sequential SQL migrations in `supabase/migrations/`:

- **Core Tables**: `participants`, `payments`, `events`, `registrations`, `teams`, `team_members`, `login_otps`, `juniors`, `attendance`, `food_attendance`, `admin_users`, `admin_event_scope`, `admin_audit_log`, `app_settings`
- **Database Functions (RPCs)**: Atomic serial ID allocation (`next_participant_serial`), concurrency-safe event seat claims (`register_participant_event`), cancellations (`cancel_participant_event`), and RLS security policies.
- **Storage**: `payment-proofs` bucket (used as fallback or primary storage alongside Google Drive).

Make sure `zin26` is exposed under **Supabase Dashboard → Settings → API → Exposed schemas** and migrations in `supabase/migrations/` are applied before running the backend.

---

## Local Development Setup

### 1. Prerequisites
- **Node.js** `20+` (verified on `v24.12.0`) & **npm**
- A configured **Supabase** project

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Environment Variables (`.env`)
Create a `.env` file in the project root with the required settings:

```env
# Server & App
HOST=0.0.0.0
PORT=5000
CORS_ORIGINS=http://localhost:5173
APP_BASE_URL=http://localhost:5173

# Supabase (Backend)
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

# Supabase (Frontend Vite)
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
VITE_SUPABASE_DISABLE_REALTIME=true

# Security Secrets (generate strong random strings)
AUTH_SECRET_KEY=replace-with-random-secret
QR_SIGNING_SECRET=replace-with-random-qr-secret

# Email (SMTP)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@example.com
SMTP_PASS=your-app-password
SMTP_FROM=your-email@example.com
ALLOW_EMAIL_SIMULATION=false

# Registration Fee, UPI Accounts & Rate Limiting
REGISTRATION_FEE_PER_HEAD=250
RATE_LIMIT_PER_MINUTE=100
TREASURER_UPI_ID=your-upi@bank
TREASURER_PAYEE_NAME=Treasurer Name
TREASURER_BANK_LABEL=Primary Bank
VITE_TREASURER_UPI_ID=your-upi@bank
VITE_TREASURER_PAYEE_NAME=Treasurer Name

# Optional Split UPI Accounts, On-Spot Desk & Integrations
TREASURER_UPI_ID_2=
TREASURER_PAYEE_NAME_2=
TREASURER_BANK_LABEL_2=
TREASURER_UPI_ID_3=
TREASURER_PAYEE_NAME_3=
TREASURER_BANK_LABEL_3=
TREASURER_UPI_3_ENABLED=false
SPOT_DESK_1_UPI_ID=
SPOT_DESK_1_ADMIN=
WHATSAPP_GROUP_URL=
VITE_WHATSAPP_GROUP_URL=
GOOGLE_DRIVE_FOLDER_ID=
GOOGLE_OAUTH_CLIENT_ID=
GOOGLE_OAUTH_CLIENT_SECRET=
GOOGLE_OAUTH_REFRESH_TOKEN=
LEADS_SHEET_URL=
LEADS_SHEET_KEY=
SHEET_SYNC_KEY=
VITE_MAINTENANCE_MODE=false
```

### 4. Run Locally (Two Terminals)
Start the Express backend (`http://127.0.0.1:5000`):
```bash
npm run server
```
Start the Vite frontend (`http://localhost:5173`, proxying `/api/*` to `:5000`):
```bash
npm run dev
```

### 5. Scripts & Testing
- `npm run test:backend` — Runs all 6 backend unit and HTTP acceptance test suites (`node --test`).
- `npm run build` — Builds the Vite production bundle into `dist/`.
- `npm run lint` — Runs ESLint across JS/JSX files (`npx eslint backend` checks backend only).
- `npm run preview` — Previews the built `dist/` bundle locally.

---

## Deploying to Vercel

This project is pre-configured for **Vercel** in `vercel.json`:

- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Serverless Function:** `api/index.js` (`1024 MB` memory, `30s` max duration, bundles `backend/**` via `includeFiles`)
- **Rewrites:**
  - `/api/:path*` → `/api/index` (Express API)
  - `/(.*)` → `/index.html` (React SPA fallback)

### Steps to Deploy
1. Push the repository to GitHub/GitLab/Bitbucket and import it into Vercel.
2. Add all production environment variables from `.env` in **Vercel → Project → Settings → Environment Variables** (ensure `APP_BASE_URL` and `CORS_ORIGINS` point to `https://zinnia-2026.tech`).
3. Deploy — Vercel builds the static frontend into `dist/` and deploys `api/index.js` automatically.
