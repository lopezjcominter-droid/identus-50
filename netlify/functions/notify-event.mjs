// Immediate e-mail alerts. POST { kind, id, projectId } with the user's Bearer token. The content is read from the
// database (never taken from the request), only recent records are announced, and the project's notification
// switch (notification_settings.enabled) is respected.
//   inspection_failed  -> admins/PMs of the project
//   punch_new          -> the person it is assigned to; admins/PMs too when the priority is High
import { rest, sendEmail, json, caller, UUID, esc } from './health/core.mjs';
import { loadSettings } from './digest/core.mjs';
import { normalizeRole } from './ai/roles.mjs';
const APP_URL = process.env.APP_URL || 'https://identus-50.netlify.app';
const RECENT_MS = 15 * 60 * 1000;
const link = (projectId, query) => `${APP_URL}/?project=${projectId}&${query}`;

async function projectUsers(projectId, settings) {
  const members = await rest(`/rest/v1/project_members?project_id=eq.${projectId}&select=user_id,role`);
  const ids = (members || []).map(m => m.user_id);
  const profiles = ids.length ? await rest(`/rest/v1/profiles?user_id=in.(${ids.join(',')})&select=user_id,name,role`) : [];
  const auth = await rest('/auth/v1/admin/users?per_page=1000');
  const emailOf = new Map((auth?.users || []).filter(u => !(u.banned_until && new Date(u.banned_until) > new Date())).map(u => [String(u.id), (u.email || '').toLowerCase()]));
  const excluded = new Set((settings.excluded_user_ids || []).map(String));
  return (members || []).filter(m => !excluded.has(String(m.user_id))).map(m => {
    const p = (profiles || []).find(x => x.user_id === m.user_id) || {};
    return { id: String(m.user_id), name: String(p.name || '').trim(), role: normalizeRole(m.role || p.role), email: emailOf.get(String(m.user_id)) || '' };
  }).filter(u => u.email);
}
const wrap = (title, rows, url) => `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0F172A;max-width:560px"><h3 style="margin:0 0 10px">${esc(title)}</h3>${rows.map(([k, v]) => `<div><b>${esc(k)}:</b> ${esc(v)}</div>`).join('')}<p style="margin-top:14px"><a href="${esc(url)}" style="background:#1E40AF;color:#fff;padding:9px 14px;border-radius:8px;text-decoration:none;font-weight:600">Open in the app</a></p><p style="color:#64748B;font-size:12px">Automated message from Identus 50. Do not reply.</p></div>`;

export default async request => {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  try {
    const me = await caller(request); if (!me) return json(401, { error: 'Not signed in' });
    const b = await request.json().catch(() => ({}));
    const projectId = String(b.projectId || ''), id = String(b.id || '');
    if (!UUID.test(projectId) || !UUID.test(id)) return json(400, { error: 'Invalid ids' });
    const [member] = await rest(`/rest/v1/project_members?project_id=eq.${projectId}&user_id=eq.${me.id}&select=role`);
    if (!member && me.role !== 'admin') return json(403, { error: 'No access to this project' });
    const settings = await loadSettings(projectId);
    if (settings.enabled === false) return json(200, { skipped: 'notifications off' });
    const users = await projectUsers(projectId, settings);
    const managers = users.filter(u => ['admin', 'pm'].includes(u.role));
    const [project] = await rest(`/rest/v1/projects?id=eq.${projectId}&select=name`);
    const pname = project?.name || 'Identus 50';
    const label = async unitId => { if (!unitId) return '—'; const [u] = await rest(`/rest/v1/units?id=eq.${unitId}&select=unit_number,building_id`); const [bd] = u?.building_id ? await rest(`/rest/v1/buildings?id=eq.${u.building_id}&select=name`) : []; return `${u?.unit_number || '—'}${bd?.name ? ' · ' + bd.name : ''}`; };
    let to = [], subject = '', html = '';
    if (b.kind === 'inspection_failed') {
      const [rec] = await rest(`/rest/v1/inspection_records?id=eq.${id}&project_id=eq.${projectId}&select=unit_id,inspection_type_id,inspector_name,fail_count,created_at`);
      if (!rec || !(rec.fail_count > 0) || Date.now() - new Date(rec.created_at).getTime() > RECENT_MS) return json(200, { skipped: 'not a recent failed inspection' });
      const [type] = await rest(`/rest/v1/inspection_types?id=eq.${rec.inspection_type_id}&select=name`);
      const items = await rest(`/rest/v1/inspection_record_items?inspection_record_id=eq.${id}&status=eq.fail&select=description,comment&order=item_index&limit=8`);
      const where = await label(rec.unit_id);
      subject = `[${pname}] Inspection FAILED — Unit ${where}`;
      html = wrap(`Inspection failed · Unit ${where}`, [['Project', pname], ['Inspection', type?.name || '—'], ['Inspector', rec.inspector_name || '—'], ['Failed items', `${rec.fail_count}`], ...(items || []).map(i => ['•', `${i.description || ''}${i.comment ? ' — ' + i.comment : ''}`])], link(projectId, 'go=punch'));
      to = managers.map(u => u.email);
    } else if (b.kind === 'punch_new') {
      const [row] = await rest(`/rest/v1/punch_list?id=eq.${id}&project_id=eq.${projectId}&select=title,priority,assigned_to,unit_id,created_at,source`);
      if (!row || row.source === 'inspection' || Date.now() - new Date(row.created_at).getTime() > RECENT_MS) return json(200, { skipped: 'not a recent manual punch item' });
      const assignee = String(row.assigned_to || '').trim().toLowerCase();
      const high = ['high', 'urgent', 'critical'].includes(String(row.priority || '').toLowerCase());
      const targets = new Set();
      if (assignee) users.filter(u => u.name.toLowerCase() === assignee).forEach(u => targets.add(u.email));
      if (high) managers.forEach(u => targets.add(u.email));
      targets.delete((me.email || '').toLowerCase());
      to = [...targets];
      const where = await label(row.unit_id);
      subject = `[${pname}] ${high ? 'HIGH priority ' : ''}Punch item${assignee ? ' assigned' : ''} — Unit ${where}`;
      html = wrap(`${high ? 'High priority punch item' : 'New punch item'}${row.assigned_to ? ` · assigned to ${row.assigned_to}` : ''}`, [['Project', pname], ['Unit', where], ['Item', row.title || '—'], ['Priority', row.priority || '—'], ['Created by', me.name || me.email]], link(projectId, `go=punch&id=${id}`));
    } else return json(400, { error: 'Unknown kind' });
    let sent = 0; for (const addr of to) { try { await sendEmail(addr, subject, html); sent++; } catch (e) { console.error('notify-event', addr, e.message); } }
    return json(200, { ok: true, sent });
  } catch (error) { return json(500, { error: error.message || 'Unexpected error' }); }
};
