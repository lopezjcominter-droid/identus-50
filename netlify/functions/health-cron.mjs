// Scheduled daily: e-mails HEALTH_ALERT_TO (comma-separated) when storage is at 80% of STORAGE_LIMIT_GB or more,
// or when the app reported many errors in the last 24 hours (HEALTH_ERROR_THRESHOLD, default 20). Silent otherwise.
import { sendEmail, storageUsage, LIMIT_BYTES, errorStats, esc } from './health/core.mjs';
const gb = n => (Number(n) / 1024 ** 3).toFixed(2) + ' GB';
export default async () => {
  const to = String(process.env.HEALTH_ALERT_TO || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!to.length) return new Response('no recipients');
  const lines = [];
  const usage = await storageUsage(); const limit = LIMIT_BYTES();
  if (usage && limit) {
    const total = usage.reduce((s, b) => s + Number(b.bytes || 0), 0);
    if (total / limit >= 0.8) lines.push(`Storage: ${gb(total)} of ${gb(limit)} used (${Math.round(total / limit * 100)}%). Last 7 days added ${gb(usage.reduce((s, b) => s + Number(b.bytes_7d || 0), 0))}.`);
  }
  const rows = await errorStats(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
  const threshold = Number(process.env.HEALTH_ERROR_THRESHOLD || 20);
  if (rows && rows.length >= threshold) {
    const top = new Map(); rows.forEach(r => top.set(r.message, (top.get(r.message) || 0) + 1));
    lines.push(`Errors in the last 24 hours: ${rows.length}. Most frequent: ${[...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([m, n]) => `“${esc(m.slice(0, 90))}” ×${n}`).join('; ')}`);
  }
  if (!lines.length) return new Response('ok');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0F172A"><h3>Identus 50 · System health alert</h3><ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul><p>Details: open the app → <b>🩺 System health</b>.</p></div>`;
  for (const addr of to) { try { await sendEmail(addr, 'Identus 50 · System health alert', html); } catch (e) { console.error('health alert', e.message); } }
  return new Response('alert sent');
};
export const config = { schedule: '0 13 * * *' };
