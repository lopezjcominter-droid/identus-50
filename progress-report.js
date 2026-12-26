// Identus 50 · Weekly Progress Report: settings (day, time, recipients, message), PDF preview and a test e-mail.
// Same idea as the Field Issues weekly e-mail. Admins/PMs only. The report itself is built on the server
// (netlify/functions/progressreport) from the unit progress and the progress photos of the week.
(() => {
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pid = () => (typeof PROJECT_ID !== 'undefined' ? PROJECT_ID : null);
  const client = () => (typeof sbClient !== 'undefined' ? sbClient : null);
  const note = msg => (typeof toast === 'function' ? toast(msg) : console.log(msg));
  const canManage = () => window.userRole === 'admin' || window.userRole === 'pm';
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DEFAULT_SUBJECT = '{project} – Weekly Reports | Week Ending {date}';
  const DEFAULT_BODY = `{greeting},

Please find attached the weekly reports for {project}, covering the week ending {date}.

{summary}

The attached PDFs include the details by system, building and unit, with photos.

Best regards,

Aireko QA/QC Automated System

This is an automated message. Please do not reply to this e-mail. For questions, contact {contact_email}.`;
  const REPORTS = [['progress', 'Progress (by system, building, unit + photos)'], ['punch', 'Punch List'], ['inspections', 'Inspections'], ['quantity', 'Quantity (takeoff vs installed)'], ['final', 'Official Final']];
  const defaults = () => ({ include: {},  enabled: false, weekday: 5, send_time: '18:00', timezone: 'America/New_York', recipients: '', subject: DEFAULT_SUBJECT, body: DEFAULT_BODY, sender_name: 'Aireko QA/QC Automated System', sender_title: '' });

  const style = document.createElement('style');
  style.textContent = '.pr-modal{position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px}.pr-box{background:#fff;border-radius:12px;padding:18px;max-height:92vh;overflow:auto;display:grid;gap:10px;box-shadow:0 20px 50px rgba(0,0,0,.3)}.pr-box h3{margin:0}.pr-box label{display:grid;gap:4px;font-size:13px;font-weight:600}.pr-actions{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}.pr-muted{color:#64748B;font-size:12px;font-weight:400}';
  document.head.appendChild(style);

  // Show the dashboard button only to admins/PMs (the role can load after this script).
  const syncButton = () => { const b = document.getElementById('progressReportBtn'); if (b) b.style.display = canManage() ? '' : 'none'; };
  setInterval(syncButton, 1500); window.addEventListener('DOMContentLoaded', syncButton);

  window.prReportSettings = async () => {
    if (!canManage()) { note('Admins or PMs only'); return; }
    let row = null;
    const { data, error } = await client().from('progress_report_settings').select('*').eq('project_id', pid()).maybeSingle();
    if (error && !/relation|does not exist|schema cache/i.test(error.message)) { note(`❌ ${error.message}`); return; }
    const tableMissing = !!error; row = data;
    const r = { ...defaults(), ...(row || {}) };
    document.getElementById('prReportModal')?.remove();
    const m = document.createElement('div'); m.id = 'prReportModal'; m.className = 'pr-modal';
    const inp = (id, label, val, extra = '') => `<label>${label}<input id="${id}" class="form-input" value="${esc(val || '')}" ${extra}></label>`;
    m.innerHTML = `<div class="pr-box" style="width:min(580px,100%)">
        <h3>✉ Weekly Reports</h3>
        ${tableMissing ? '<div class="pr-muted" style="background:#FEF3C7;border-radius:6px;padding:8px;color:#92400E">Automatic e-mail is not set up yet (the settings table is missing in Supabase). You can still preview the PDF.</div>' : ''}
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="prRepOn" ${r.enabled ? 'checked' : ''}> Send automatically</label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <label>Day<select id="prRepDay" class="form-select">${DAYS.map((d, k) => `<option value="${k}" ${Number(r.weekday) === k ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
          ${inp('prRepTime', 'Time (Eastern)', r.send_time, 'type="time"')}
        </div>
        <div style="display:grid;gap:4px"><div style="font-size:13px;font-weight:600">Reports attached to the e-mail</div>${REPORTS.map(([k, t]) => `<label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="checkbox" class="pr-inc" data-k="${k}" ${(r.include || {})[k] === false ? '' : 'checked'}> ${t} <a href="#" class="pr-muted" onclick="prReportRun('pdf', this, '${k}');return false" style="margin-left:auto">Preview</a></label>`).join('')}</div>
        <label>Recipients (comma separated)<textarea id="prRepTo" class="form-input" rows="2" placeholder="name@company.com, gc@company.com">${esc(r.recipients)}</textarea></label>
        ${inp('prRepSubject', 'Subject', r.subject)}
        <label>Body<textarea id="prRepBody" class="form-input" rows="12">${esc(r.body)}</textarea></label>
        ${inp('prRepTitle', 'Contact e-mail for questions', r.sender_title, 'type="email"')}
        <div class="pr-muted">Fields: {project} {date} {overall} {delta} {completed} {systems_total} {active_units} {photos_week} {contact_email} {summary} (one line per report). One e-mail with the selected PDFs attached; this project only.${r.last_sent_at ? ' Last sent: ' + new Date(r.last_sent_at).toLocaleString('en-US') : ''}</div>
        <div class="pr-actions">
          <button type="button" class="btn btn-secondary" onclick="prReportRun('pdf', this, 'all')">📄 Preview selected</button>
          <button type="button" class="btn btn-secondary" onclick="prReportRun('test', this)">✉ Send me a test</button>
          <button type="button" class="btn btn-secondary" onclick="document.getElementById('prRepSubject').value=${esc(JSON.stringify(DEFAULT_SUBJECT)).replace(/"/g, '&quot;')};document.getElementById('prRepBody').value=window.prDefaultBody()">Reset text</button>
          <button type="button" class="btn btn-secondary" onclick="document.getElementById('prReportModal').remove()">Cancel</button>
          <button type="button" class="btn btn-primary" onclick="prReportSave(this)">Save</button>
        </div>
      </div>`;
    document.body.appendChild(m);
    // The opening greeting follows the chosen send time (before noon / before 6 pm / evening).
    const greetingFor = t => { const h = Number(String(t || '18:00').split(':')[0]); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
    const syncGreeting = () => {
      const ta = document.getElementById('prRepBody'), tm = document.getElementById('prRepTime'); if (!ta || !tm) return;
      ta.value = ta.value.replace(/^(\s*)(Good (morning|afternoon|evening)|\{greeting\})/i, `$1${greetingFor(tm.value)}`);
    };
    document.getElementById('prRepTime')?.addEventListener('input', syncGreeting);
    document.getElementById('prRepTime')?.addEventListener('change', syncGreeting);
    syncGreeting();
  };
  window.prDefaultBody = () => DEFAULT_BODY;

  const showPdf = (bytes, filename) => {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    document.getElementById('prPdfPreview')?.remove();
    const v = document.createElement('div'); v.id = 'prPdfPreview'; v.className = 'pr-modal'; v.style.zIndex = '10001';
    v.innerHTML = `<div class="pr-box" style="width:min(900px,100%);height:90vh;grid-template-rows:auto 1fr">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><strong style="flex:1">${esc(filename || 'Progress Report')}</strong><button type="button" class="btn btn-primary" id="prPdfPrint">🖨 Print</button><a class="btn btn-secondary" href="${url}" download="${esc(filename || 'Progress_Report.pdf')}">⬇ Download</a><button type="button" class="btn btn-secondary" onclick="document.getElementById('prPdfPreview').remove()">Close</button></div>
        <iframe id="prPdfFrame" src="${url}" title="Report preview" style="width:100%;height:100%;border:1px solid #E2E8F0;border-radius:8px"></iframe></div>`;
    document.body.appendChild(v);
    document.getElementById('prPdfPrint').onclick = () => { try { const f = document.getElementById('prPdfFrame'); f.contentWindow.focus(); f.contentWindow.print(); } catch (_) { window.open(url, '_blank'); } };
  };

  // Preview the PDF or e-mail a test to yourself (uses the saved settings: save first).
  window.prReportRun = async (action, btn, report) => {
    const old = btn.textContent; btn.disabled = true; btn.textContent = 'Working…';
    try {
      const { data: { session } } = await client().auth.getSession();
      const r = await fetch('/.netlify/functions/pr-report', { method: 'POST', signal: AbortSignal.timeout(120000), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '') }, body: JSON.stringify({ action, projectId: pid(), report, reports: [...document.querySelectorAll('.pr-inc')].filter(c => c.checked).map(c => c.dataset.k) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      if (action === 'pdf') showPdf(Uint8Array.from(atob(j.pdf), c => c.charCodeAt(0)), j.filename);
      else note(`✅ Test sent to ${j.sentTo} (${(j.attached || []).length} PDFs)${j.errors?.length ? ' · failed: ' + j.errors.join('; ') : ''}`);
    } catch (e) { note(`❌ ${e.message}`); }
    finally { btn.disabled = false; btn.textContent = old; }
  };

  window.prReportSave = async btn => {
    const v = id => document.getElementById(id)?.value.trim() || '';
    const recipients = v('prRepTo').split(/[,;\s]+/).filter(Boolean);
    const bad = recipients.filter(e => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
    if (bad.length) { note(`Check these e-mails: ${bad.join(', ')}`); return; }
    const on = document.getElementById('prRepOn').checked;
    if (on && !recipients.length) { note('Add at least one recipient'); return; }
    if (!v('prRepSubject') || !v('prRepBody')) { note('Subject and body are required'); return; }
    btn.disabled = true;
    const row = { project_id: pid(), enabled: on, weekday: Number(v('prRepDay')), send_time: v('prRepTime') || '18:00', timezone: 'America/New_York', recipients: recipients.join(', '), subject: v('prRepSubject'), body: document.getElementById('prRepBody').value.trim(), sender_name: 'Aireko QA/QC Automated System', sender_title: v('prRepTitle'), updated_at: new Date().toISOString() };
    const include = {}; document.querySelectorAll('.pr-inc').forEach(c => { include[c.dataset.k] = c.checked; });
    if (!Object.values(include).some(Boolean)) { btn.disabled = false; note('Select at least one report'); return; }
    let { error } = await client().from('progress_report_settings').upsert({ ...row, include }, { onConflict: 'project_id' });
    if (error && /include/i.test(error.message)) { ({ error } = await client().from('progress_report_settings').upsert(row, { onConflict: 'project_id' })); if (!error) note('Saved, but the report selection needs the new SQL in Supabase (all reports are sent for now)'); }
    btn.disabled = false;
    if (error) { note(`❌ ${/relation|does not exist|schema cache/i.test(error.message) ? 'run the progress report SQL in Supabase first' : error.message}`); return; }
    document.getElementById('prReportModal')?.remove();
    note(on ? `✅ Weekly reports e-mail on: ${DAYS[row.weekday]} ${row.send_time}` : 'Weekly reports e-mail saved (off)');
  };
})();
