// Receives errors seen by the app on users' devices: POST { kind, message, stack, url, version, online, projectId }
// with the user's Bearer token. Stored in client_errors (service role only). Admins read them in System health.
import { rest, json, caller, UUID } from './health/core.mjs';
const clip = (v, n) => String(v == null ? '' : v).slice(0, n);
export default async request => {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  try {
    const me = await caller(request);
    if (!me) return json(401, { error: 'Not signed in' });
    const b = await request.json().catch(() => ({}));
    const message = clip(b.message, 600); if (!message) return json(400, { error: 'No message' });
    // Flood guard: at most 40 reports per user per 10 minutes.
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const recent = await rest(`/rest/v1/client_errors?user_id=eq.${me.id}&created_at=gte.${encodeURIComponent(since)}&select=id&limit=41`);
    if ((recent || []).length > 40) return json(429, { error: 'Too many reports' });
    const fingerprint = clip(String(b.kind || '') + '|' + message.replace(/\d+/g, '#').slice(0, 160), 220);
    await rest('/rest/v1/client_errors', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
      project_id: UUID.test(String(b.projectId || '')) ? b.projectId : null, user_id: me.id, user_email: me.email, kind: clip(b.kind, 30) || 'error',
      message, stack: clip(b.stack, 2000), url: clip(b.url, 300), app_version: clip(b.version, 80), online: b.online !== false, ua: clip(request.headers.get('user-agent'), 250), fingerprint
    }) });
    return json(200, { ok: true });
  } catch (error) { return json(500, { error: error.message || 'Unexpected error' }); }
};
