// Weekly Progress Report, on demand (admins/PMs): POST { action: 'test' | 'pdf', projectId } with the user's Bearer token.
// test = e-mail this project's report to yourself; pdf = download the PDF.
import { PDFDocument } from 'pdf-lib';
import { rest } from './digest/core.mjs';
import { normalizeRole } from './ai/roles.mjs';
import { sendReport, relayReport } from './fireport/core.mjs';
import { loadProgressSettings, buildProgressReport } from './progressreport/core.mjs';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export default async request => {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  try {
    const token = String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return json(401, { error: 'Not signed in' });
    const me = await fetch(`${process.env.SUPABASE_URL || 'https://kihsukzcbohmxovbyisi.supabase.co'}/auth/v1/user`, { headers: { apikey: process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${token}` } }).then(r => r.ok ? r.json() : null);
    if (!me?.id) return json(401, { error: 'Invalid session' });
    const body = await request.json().catch(() => ({}));
    const projectId = String(body.projectId || '');
    if (!UUID.test(projectId)) return json(400, { error: 'Invalid project' });
    const [profile] = await rest(`/rest/v1/profiles?user_id=eq.${me.id}&select=role`);
    const [member] = await rest(`/rest/v1/project_members?project_id=eq.${projectId}&user_id=eq.${me.id}&select=role`);
    const role = normalizeRole(member?.role || profile?.role);
    // Anyone on the project may download the PDF; only admins/PMs send e-mails.
    if (body.action === 'pdf' ? !(member || profile?.role === 'admin') : !['admin', 'pm'].includes(role)) return json(403, { error: body.action === 'pdf' ? 'No access to this project' : 'Admins or PMs only' });
    const settings = await loadProgressSettings(projectId) || {};
    if (body.report === 'all' && Array.isArray(body.reports)) settings.include = Object.fromEntries(['progress', 'punch', 'inspections', 'quantity', 'final'].map(k => [k, body.reports.includes(k)]));
    const only = ['progress', 'punch', 'inspections', 'quantity', 'final'].includes(body.report) ? body.report : null;
    const report = await buildProgressReport(projectId, settings, new Date(), only);
    if (body.action === 'pdf' && body.report === 'all') {
      const keys = (Array.isArray(body.reports) ? body.reports : []).filter(k => report.parts[k]);
      if (!keys.length) return json(400, { error: 'Select at least one report' });
      const merged = await PDFDocument.create();
      for (const k of keys) { const src = await PDFDocument.load(Buffer.from(report.parts[k].content, 'base64')); (await merged.copyPages(src, src.getPageIndices())).forEach(pg => merged.addPage(pg)); }
      return json(200, { filename: `${report.parts.progress.filename.replace(/_Progress_Report/, '_Weekly_Reports')}`, pdf: Buffer.from(await merged.save()).toString('base64'), subject: report.subject, errors: report.errors || [] });
    }
    if (body.action === 'pdf') { const part = report.parts[only || 'progress']; if (!part) return json(500, { error: 'This report could not be built' + (report.errors?.length ? ': ' + report.errors.join('; ') : '') }); return json(200, { filename: part.filename, pdf: part.content, subject: report.subject }); }
    if (body.action === 'test') { if (process.env.FI_RELAY_TO) await relayReport(projectId, [me.email], report); else await sendReport([me.email], report); return json(200, { ok: true, sentTo: me.email, attached: report.attachments.map(a => a.filename), errors: report.errors || [] }); }
    return json(400, { error: 'Unknown action' });
  } catch (error) { return json(500, { error: error.message || 'Unexpected error' }); }
};
