// System health for admins: GET with the user's Bearer token. Storage used per bucket + errors seen in the app.
import { json, caller, storageUsage, LIMIT_BYTES, errorStats } from './health/core.mjs';
export default async request => {
  if (request.method !== 'GET') return json(405, { error: 'GET only' });
  try {
    const me = await caller(request);
    if (!me) return json(401, { error: 'Not signed in' });
    if (me.role !== 'admin') return json(403, { error: 'Admins only' });
    const usage = await storageUsage();
    const rows = await errorStats(new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString());
    const groups = new Map();
    (rows || []).forEach(r => {
      const g = groups.get(r.fingerprint) || { message: r.message, kind: r.kind, count: 0, lastSeen: r.created_at, users: new Set(), version: r.app_version, url: r.url };
      g.count++; if (r.user_email) g.users.add(r.user_email); groups.set(r.fingerprint, g);
    });
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    return json(200, {
      storage: usage ? { buckets: usage, totalBytes: usage.reduce((s, b) => s + Number(b.bytes || 0), 0), limitBytes: LIMIT_BYTES() || null } : { missing: true },
      errors: rows ? { last24h: rows.filter(r => new Date(r.created_at).getTime() > dayAgo).length, last7d: rows.length, groups: [...groups.values()].map(g => ({ ...g, users: [...g.users].slice(0, 5) })).sort((a, b) => b.count - a.count).slice(0, 40) } : { missing: true }
    });
  } catch (error) { return json(500, { error: error.message || 'Unexpected error' }); }
};
