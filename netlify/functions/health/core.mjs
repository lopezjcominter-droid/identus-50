// Shared helpers for the client-log / system-health / health-cron / notify-event functions.
import { rest, sendEmail } from '../digest/core.mjs';
import { normalizeRole } from '../ai/roles.mjs';
export { rest, sendEmail };
export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://kihsukzcbohmxovbyisi.supabase.co';
export const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Who is calling: { id, email, role } from the Bearer token, or null.
export async function caller(request) {
  const token = String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const me = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '', Authorization: `Bearer ${token}` } }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (!me?.id) return null;
  let role = '';
  try { const [profile] = await rest(`/rest/v1/profiles?user_id=eq.${me.id}&select=role,name`); role = normalizeRole(profile?.role); return { id: me.id, email: me.email || '', role, name: profile?.name || '' }; } catch (_) { return { id: me.id, email: me.email || '', role, name: '' }; }
}

// Storage per bucket via the storage_usage() SQL function; null when it has not been created yet.
export async function storageUsage() {
  try { return await rest('/rest/v1/rpc/storage_usage', { method: 'POST', body: '{}' }); } catch (_) { return null; }
}
export const LIMIT_BYTES = () => { const gb = Number(process.env.STORAGE_LIMIT_GB || 0); return gb > 0 ? gb * 1024 ** 3 : 0; };
export async function errorStats(sinceIso) {
  try {
    const rows = await rest(`/rest/v1/client_errors?created_at=gte.${encodeURIComponent(sinceIso)}&select=message,kind,fingerprint,created_at,user_email,app_version,url,project_id&order=created_at.desc&limit=1000`);
    return rows || [];
  } catch (_) { return null; }
}
