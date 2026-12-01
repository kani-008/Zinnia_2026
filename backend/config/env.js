import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(backendDir, '..');

// Load root .env first, then backend/.env without overriding existing env vars.
const rootEnv = path.join(rootDir, '.env');
if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv, override: false });
}

const backendEnv = path.join(backendDir, '.env');
if (fs.existsSync(backendEnv)) {
  dotenv.config({ path: backendEnv, override: false });
}

export { backendDir, rootDir };
