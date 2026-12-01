import './env.js';

export const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
export const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '';
export const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';

export function getHeaders(preferReturn = 'representation') {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    Prefer: `return=${preferReturn}`,
  };
}
