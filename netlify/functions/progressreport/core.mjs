// Weekly Progress Report: PDF (pdf-lib) + e-mail, same delivery as the Field Issues report
// (Resend, or the Power Automate relay). Settings live in progress_report_settings (one row per project).
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { PDFString } from 'pdf-lib';
import { appLink } from './kit.mjs';
import { runExtras, included } from './bundle.mjs';
import { rest } from '../digest/core.mjs';
import { createHash } from 'node:crypto';
import { localParts, sendReport, relayReport, setPhotoPx, esc, safe, fmtDate, fetchJpeg, cacheGet, cachePut, sha1, COMPANY, CONFIDENTIAL, APP_URL, DAY } from '../fireport/core.mjs';

const SYSTEM_ORDER = ['Rough-In', 'Trim-Out', 'Fire-Stop', 'Wiring', 'Electric Panel', 'Testing', 'Data', 'Fire Alarm', 'Lighting', 'Underground'];
const DISPLAY = { 'Electric Panel': 'Electrical Panel / Load Center' };
const canon = n => { const raw = String(n || '').trim(); return /^electric(?:al)? dashboard(?:\s*\/\s*load center)?$/i.test(raw) ? 'Electric Panel' : raw; };
const label = n => DISPLAY[canon(n)] || canon(n);
const parseEvents = v => { if (Array.isArray(v)) return v; if (typeof v !== 'string' || !v.trim()) return []; try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch (_) { return []; } };
const tsOf = e => Date.parse(e?.timestamp || e?.date || e?.createdAt || '');

async function restAll(path, pageSize = 500) {
  const out = [];
  for (let offset = 0; offset < 100000; offset += pageSize) {
    const rows = await rest(`${path}${path.includes('?') ? '&' : '?'}limit=${pageSize}&offset=${offset}`) || [];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

export async function loadProgressSettings(projectId) {
  try { const [row] = await rest(`/rest/v1/progress_report_settings?project_id=eq.${projectId}&select=*`); return row || null; }
  catch (_) { return null; } // table not created yet: the PDF still works with defaults
}

// Collects everything the report needs for one project.
async function gather(projectId, settings, now) {
  const [project] = await rest(`/rest/v1/projects?id=eq.${projectId}&select=name`);
  const buildings = new Map((await restAll(`/rest/v1/buildings?project_id=eq.${projectId}&select=id,name&order=id`) || []).map(b => [b.id, b.name]));
  const units = await restAll(`/rest/v1/units?project_id=eq.${projectId}&kind=eq.apartment&select=id,unit_number,floor,building_id&order=id`);
  const rows = await restAll(`/rest/v1/unit_systems_status?project_id=eq.${projectId}&select=unit_id,system_id,progress,status,photos,events,updated_at&order=unit_id`, 200);
  const unitById = new Map(units.map(u => [u.id, { id: u.id, apt: u.unit_number, floor: u.floor || '', building: buildings.get(u.building_id) || '', systems: {} }]));
  const lastSent = Date.parse(settings?.last_sent_at || '');
  const since = Number.isFinite(lastSent) ? Math.min(now.getTime(), lastSent) : now.getTime() - 7 * DAY;
  const snapshot = settings?.last_snapshot && typeof settings.last_snapshot === 'object' ? settings.last_snapshot : null;
  const photos = []; const current = {};
  for (const r of rows) {
    const u = unitById.get(r.unit_id); if (!u) continue;
    const system = canon(r.system_id); const progress = Math.max(0, Math.min(100, Number(r.progress) || 0));
    const key = `${r.unit_id}|${system}`; current[key] = progress;
    const events = parseEvents(r.events);
    // Change this week: against the previous report's snapshot; first report: from the progress recorded in events.
    let before = null;
    if (snapshot) before = Number.isFinite(Number(snapshot[key])) ? Number(snapshot[key]) : 0;
    else { const prior = events.filter(e => tsOf(e) <= since && Number.isFinite(Number(e.progress))).sort((a, b) => tsOf(a) - tsOf(b)).at(-1); before = prior ? Number(prior.progress) : (events.some(e => tsOf(e) > since) ? 0 : progress); }
    const delta = progress - before;
    const weekEvents = events.filter(e => tsOf(e) > since && tsOf(e) <= now.getTime());
    u.systems[system] = { progress, delta, active: delta !== 0 || weekEvents.length > 0, last: Math.max(0, ...events.map(tsOf).filter(Number.isFinite)) || Date.parse(r.updated_at || '') || 0 };
    for (const e of weekEvents) for (const img of (e.images || [])) if (typeof img === 'string' && /^https?:\/\//.test(img)) photos.push({ img, t: tsOf(e), unit: u.apt, building: u.building, system, by: e.by || '' });
  }
  const list = [...unitById.values()].filter(u => Object.keys(u.systems).length)
    .sort((a, b) => a.building.localeCompare(b.building) || String(a.floor).localeCompare(String(b.floor)) || String(a.apt).localeCompare(String(b.apt), undefined, { numeric: true }));
  return { name: project?.name || 'Project', units: list, photos, since, current, unitInfo: unitById };
}

const avg = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const sign = d => (Math.abs(d) < 0.05 ? '0' : (d > 0 ? '+' : '') + d.toFixed(1));

function summarize(g) {
  const all = g.units.flatMap(u => Object.entries(u.systems).map(([system, s]) => ({ ...s, system, unit: u })));
  const bySystem = new Map(); const byBuilding = new Map();
  for (const x of all) {
    (bySystem.get(x.system) || bySystem.set(x.system, []).get(x.system)).push(x);
    (byBuilding.get(x.unit.building || '—') || byBuilding.set(x.unit.building || '—', []).get(x.unit.building || '—')).push(x);
  }
  const systems = [...bySystem.keys()].sort((a, b) => (SYSTEM_ORDER.indexOf(a) + 1 || 99) - (SYSTEM_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  return {
    all, systems, bySystem, byBuilding,
    overall: avg(all.map(x => x.progress)), delta: avg(all.map(x => x.delta)),
    completed: all.filter(x => x.progress >= 100).length, total: all.length,
    activeUnits: g.units.filter(u => Object.values(u.systems).some(s => s.active)).length,
  };
}

// Four KPI tiles shown above the summary bullets (only for the reports that are included).
function kpiTiles(vars) {
  const t = [['Overall progress', `${vars.overall}%`, vars.delta + ' this week']];
  if ('punch_open' in vars) t.push(['Open punch items', vars.punch_open, `${vars.punch_closed_week} closed this week`]);
  if ('insp_week' in vars) t.push(['Inspections this week', vars.insp_week, `${vars.insp_still_failing} still failing`]);
  if ('final_passed' in vars) t.push(['Official Final passed', vars.final_passed, `${vars.final_ready} ready`]);
  const w = Math.floor(100 / t.length);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;border-collapse:separate;border-spacing:6px 0"><tr>${t.map(([l, v, n]) => `<td width="${w}%" style="background:#F1F5F9;border-radius:8px;padding:10px 8px;text-align:center;vertical-align:top"><div style="font-size:8.5pt;color:#64748B">${esc(l)}</div><div style="font-size:18pt;font-weight:700;color:#1E3A8A;line-height:1.2">${esc(String(v))}</div><div style="font-size:8pt;color:#64748B">${esc(String(n))}</div></td>`).join('')}</tr></table>`;
}

function emailParts(text, tiles) {
  const para = p => {
    const lines = p.split('\n');
    if (lines.every(l => /^\s*[•\-]\s+/.test(l))) return `<ul style="margin:0 0 12px 18px;padding:0">${lines.map(l => `<li style="margin:0 0 2px">${esc(l.replace(/^\s*[•\-]\s+/, ''))}</li>`).join('')}</ul>`;
    return `<p style="margin:0 0 12px">${lines.map(esc).join('<br>')}</p>`;
  };
  const [rawMain, notice] = text.split(/\n\s*\n(?=This is an automated message)/);
  const mainText = rawMain.replace(/\s*Aireko QA\/QC Automated System\s*$/, '');
  const html = `<span style="display:none;font-size:0;color:transparent">IDSTART-7Q</span><div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;color:#000">
    ${(() => { const h = mainText.trim().split(/\n{2,}/).map(para).join(''); const i = h.indexOf('<ul'); return tiles && i >= 0 ? h.slice(0, i) + tiles + h.slice(i) : h; })()}
    <p style="margin:16px 0 0;font-size:10pt;line-height:1.35">Aireko QA/QC Automated System<br><b>${COMPANY[0]}</b><br>${COMPANY[1]}<br>${COMPANY[2]}<br>${COMPANY[3].replace(' | ', '<br>')}<br><a href="https://www.airekoenergygroup.com" style="color:#0563C1">${COMPANY[4]}</a></p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 0;border-collapse:collapse"><tr>
      <td style="vertical-align:middle;padding:0 10px 0 0"><img src="${APP_URL}/assets/aeg-logo.png" alt="AEG Aireko Energy Group" height="44" style="height:44px;width:auto;border:0;display:block"></td>
      <td style="vertical-align:middle;border-left:1px solid #9CA3AF;padding:0 0 0 10px"><img src="${APP_URL}/assets/abc-top-performers-2025.png" alt="ABC 2025 Top Performers" height="60" style="height:60px;width:auto;border:0;display:block"></td>
    </tr></table>
    ${notice ? `<p style="margin:14px 0 0;font-size:8.5pt;color:#555">${esc(notice.trim())}</p>` : ''}
    <p style="margin:6px 0 0;font-size:7.5pt;color:#9CA3AF;line-height:1.35">${esc(CONFIDENTIAL)}</p>
  </div>`;
  return { html, text: `${text}\n\n--\n${COMPANY.join('\n')}\n\n${CONFIDENTIAL}` };
}

const MAX_PHOTOS = 24;
const attach = (progressB64, progressName, inc, extras) => {
  const parts = { progress: { filename: progressName, content: progressB64 } };
  for (const x of extras) if (x.bytes) parts[x.key] = { filename: x.filename, content: Buffer.from(x.bytes).toString('base64') };
  return { parts, list: Object.keys(parts).filter(k => inc[k] !== false).map(k => parts[k]) };
};
async function buildOnce(projectId, settings, now, opts) {
  const tz = settings?.timezone || 'America/New_York';
  const g = await gather(projectId, settings, now);
  const S = summarize(g);
  const date = fmtDate(now, tz);
  const inc = included(settings);
  const extras = opts.only === 'progress' ? [] : await runExtras(settings, { projectId, name: g.name, tz, now, since: new Date(g.since), g, unitInfo: g.unitInfo, px: opts.px, maxPhotos: Math.min(opts.maxPhotos, 12) }, opts.only);
  const extraVars = Object.assign({}, ...extras.map(x => x.vars || {}));
  const summary = ['Progress: ' + S.overall.toFixed(0) + '% overall (' + sign(S.delta) + ' pts this week)', ...extras.flatMap(x => x.lines || [])].map(l => '• ' + l).join('\n');
  const vars = { ...extraVars, summary, project: g.name, date, overall: S.overall.toFixed(0), delta: sign(S.delta) + ' pts', completed: S.completed, systems_total: S.total, active_units: S.activeUnits, photos_week: g.photos.length, contact_email: settings?.sender_title || 'your Aireko project manager' };
  // Greeting follows the send time in the project's time zone; a hard-coded "Good afternoon," at the start of a saved body adapts too.
  const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: settings?.timezone || 'America/New_York' }).format(now)) % 24;
  vars.greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const fill = t => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  const subject = fill(settings?.subject || '{project} – Weekly Progress Report | Week Ending {date}');
  const { html, text } = emailParts(fill(settings?.body || '').replace(/^(\s*)Good (morning|afternoon|evening)\b/i, `$1${vars.greeting}`), kpiTiles(vars));
  const filename = `${g.name.replace(/[^\w]+/g, '_')}_Progress_Report_${new Date(now).toISOString().slice(0, 10)}.pdf`;

  // Photos: spread over the systems (round-robin, newest first), at most opts.maxPhotos.
  const bySys = new Map();
  for (const p of g.photos.sort((a, b) => b.t - a.t)) (bySys.get(p.system) || bySys.set(p.system, []).get(p.system)).push(p);
  const picked = []; for (let k = 0; picked.length < opts.maxPhotos; k++) { let any = false; for (const sys of S.systems) { const p = bySys.get(sys)?.[k]; if (p && picked.length < opts.maxPhotos) { picked.push(p); any = true; } } if (!any) break; }

  const pdfKey = `pr-reports/${projectId}/${sha1(JSON.stringify({ v: 2, opts, date, tz, cur: g.current, since: g.since, ph: picked.map(p => p.img) }))}.pdf`;
  const cached = await cacheGet(pdfKey);
  if (cached && cached.length > 500) { const b64 = Buffer.from(cached).toString('base64'); return { subject, html, text, pdf: b64, filename, ...(() => { const a = attach(b64, filename, inc, extras); return { attachments: a.list, parts: a.parts }; })(), counts: vars, snapshot: g.current, errors: extras.filter(x => x.error).map(x => `${x.key}: ${x.error}`) }; }
  setPhotoPx(opts.px);
  for (let k = 0; k < picked.length; k += 12) await Promise.all(picked.slice(k, k + 12).map(p => fetchJpeg(p.img)));

  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 36; const BLUE = rgb(0.043, 0.325, 0.58), GRAY = rgb(0.39, 0.45, 0.55), DARK = rgb(0.06, 0.09, 0.16), GREEN = rgb(0.09, 0.64, 0.29), LINE = rgb(0.89, 0.91, 0.94);
  let page, y;
  let logo = null; try { const l = await fetchJpeg(`${APP_URL}/assets/aeg-logo.png`); if (l) logo = await pdf.embedPng(l.buf); } catch (_) {}
  const wk = `Week of ${fmtDate(g.since, tz)} – ${date}`;
  const newPage = () => {
    page = pdf.addPage([W, H]); y = H - M;
    if (logo) { const h = 40, w = logo.width * h / logo.height; page.drawImage(logo, { x: M, y: y - h, width: w, height: h }); }
    page.drawText('QA/QC Automated System', { x: M, y: y - 52, size: 8, font, color: GRAY });
    const rd = safe(`Report date: ${date}`); page.drawText(rd, { x: W - M - font.widthOfTextAtSize(rd, 9), y: y - 14, size: 9, font, color: GRAY });
    page.drawText(safe(wk), { x: W - M - font.widthOfTextAtSize(safe(wk), 9), y: y - 27, size: 9, font, color: GRAY });
    page.drawRectangle({ x: M, y: y - 60, width: W - 2 * M, height: 2.5, color: BLUE });
    y -= 76;
  };
  const need = h => { if (y - h < M + 30) newPage(); };
  const section = t => { need(60); page.drawText(t, { x: M, y, size: 12, font: bold, color: BLUE }); page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.7, color: rgb(0.8, 0.84, 0.88) }); y -= 18; };
  const bar = (x, yy, w, v) => { page.drawRectangle({ x, y: yy, width: w, height: 7, color: rgb(0.9, 0.92, 0.95) }); if (v > 0) page.drawRectangle({ x, y: yy, width: Math.max(1, w * Math.min(100, v) / 100), height: 7, color: v >= 100 ? GREEN : BLUE }); };
  const deltaColor = d => (d > 0.05 ? GREEN : GRAY);
  const progressTable = (title, rows) => {
    // rows: [name, units, avgProgress, delta, completed]
    need(40 + rows.length * 17);
    page.drawRectangle({ x: M, y: y - 14, width: W - 2 * M, height: 14, color: rgb(0.945, 0.96, 0.976) });
    [[title.toUpperCase(), M + 4], ['UNITS', M + 225], ['PROGRESS', M + 270], ['THIS WEEK', M + 420], ['DONE', M + 485]].forEach(([t, x]) => page.drawText(t, { x, y: y - 10, size: 7, font: bold, color: GRAY }));
    y -= 14;
    for (const [name, n, v, d, done] of rows) {
      need(18);
      page.drawText(safe(name).slice(0, 44), { x: M + 4, y: y - 12, size: 9, font, color: DARK });
      page.drawText(String(n), { x: M + 225, y: y - 12, size: 9, font, color: DARK });
      bar(M + 270, y - 11, 90, v); page.drawText(`${v.toFixed(0)}%`, { x: M + 366, y: y - 12, size: 9, font: bold, color: DARK });
      page.drawText(`${sign(d)} pts`, { x: M + 420, y: y - 12, size: 9, font, color: deltaColor(d) });
      page.drawText(String(done), { x: M + 485, y: y - 12, size: 9, font, color: DARK });
      y -= 17; page.drawLine({ start: { x: M, y: y + 1 }, end: { x: W - M, y: y + 1 }, thickness: 0.5, color: LINE });
    }
    y -= 12;
  };

  newPage();
  page.drawText('Weekly Progress Report', { x: M, y, size: 18, font: bold, color: DARK }); y -= 16;
  page.drawText(safe(`Project: ${g.name}`), { x: M, y, size: 10, font, color: GRAY }); y -= 22;
  const kpis = [[`${S.overall.toFixed(0)}%`, `Overall progress (${sign(S.delta)} pts)`, BLUE], [`${S.completed}/${S.total}`, 'Systems completed', GREEN], [S.activeUnits, 'Units with activity', DARK], [g.photos.length, 'Progress photos this week', DARK]];
  const kw = (W - 2 * M - 24) / 4;
  kpis.forEach(([n, l, c], k) => { const x = M + k * (kw + 8); page.drawRectangle({ x, y: y - 46, width: kw, height: 46, borderColor: LINE, borderWidth: 1 }); page.drawText(safe(String(n)), { x: x + 8, y: y - 24, size: 18, font: bold, color: c }); page.drawText(safe(l).slice(0, 30), { x: x + 8, y: y - 38, size: 7, font, color: GRAY }); });
  y -= 64;

  const sysRows = S.systems.map(s => { const a = S.bySystem.get(s); return [label(s), a.length, avg(a.map(x => x.progress)), avg(a.map(x => x.delta)), a.filter(x => x.progress >= 100).length]; });
  section('Progress by system'); progressTable('System', sysRows);
  const bRows = [...S.byBuilding.entries()].map(([b, a]) => [b, new Set(a.map(x => x.unit.id)).size, avg(a.map(x => x.progress)), avg(a.map(x => x.delta)), a.filter(x => x.progress >= 100).length]);
  section('Progress by building'); progressTable('Building', bRows);

  // Unit status matrix.
  section('Status of every unit');
  const cols = S.systems; const lw = 150; const cwid = (W - 2 * M - lw) / Math.max(1, cols.length);
  const matrixHeader = () => {
    page.drawRectangle({ x: M, y: y - 16, width: W - 2 * M, height: 16, color: rgb(0.945, 0.96, 0.976) });
    page.drawText('UNIT', { x: M + 4, y: y - 11, size: 7, font: bold, color: GRAY });
    cols.forEach((s, k) => page.drawText(safe(label(s)).replace('Electrical Panel / Load Center', 'Elec. Panel').slice(0, 14).toUpperCase(), { x: M + lw + k * cwid + 3, y: y - 11, size: 6, font: bold, color: GRAY }));
    y -= 16;
  };
  matrixHeader();
  for (const u of g.units) {
    if (y - 14 < M + 30) { newPage(); matrixHeader(); }
    { const t = safe(`${u.building} · ${u.floor} · ${u.apt}`).slice(0, 36), LINKC = rgb(0.02, 0.37, 0.76), tw = font.widthOfTextAtSize(t, 8);
        page.drawText(t, { x: M + 4, y: y - 10, size: 8, font, color: LINKC }); page.drawLine({ start: { x: M + 4, y: y - 11.5 }, end: { x: M + 4 + tw, y: y - 11.5 }, thickness: 0.5, color: LINKC });
        page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [M + 4, y - 12, M + 4 + tw, y - 2], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(appLink(projectId, { go: 'unit', apt: u.apt, b: u.building, f: u.floor, tab: 'overview' })) } }))); }
    cols.forEach((s, k) => {
      const v = u.systems[s]; if (!v) return;
      const x = M + lw + k * cwid; const c = v.progress >= 100 ? rgb(0.78, 0.93, 0.82) : v.progress > 0 ? rgb(0.82, 0.89, 0.97) : rgb(0.95, 0.96, 0.97);
      page.drawRectangle({ x: x + 1, y: y - 13, width: cwid - 2, height: 13, color: c });
      page.drawText(`${Math.round(v.progress)}%${v.delta > 0.05 ? ' ▲'.replace('▲', '+') : ''}`, { x: x + 4, y: y - 10, size: 7.5, font: v.delta > 0.05 ? bold : font, color: v.progress >= 100 ? rgb(0.05, 0.4, 0.15) : DARK });
    });
    y -= 14;
  }
  y -= 8;
  page.drawText('Bold % with + = progress changed this week.', { x: M, y: y - 6, size: 7, font, color: GRAY }); y -= 16;

  // Photos.
  if (picked.length) {
    newPage(); section('Progress photos this week');
    const pw = (W - 2 * M - 20) / 3, ph = 130; let col = 0;
    for (const p of picked) {
      if (col === 0) need(ph + 34);
      const x = M + col * (pw + 10);
      const img = await fetchJpeg(p.img);
      page.drawRectangle({ x, y: y - ph, width: pw, height: ph, color: rgb(0.96, 0.97, 0.98) });
      if (img) { try { const e = img.png ? await pdf.embedPng(img.buf) : await pdf.embedJpg(img.buf); const s = Math.min(pw / e.width, ph / e.height); page.drawImage(e, { x: x + (pw - e.width * s) / 2, y: y - ph + (ph - e.height * s) / 2, width: e.width * s, height: e.height * s }); } catch (_) {} }
      page.drawText(safe(`Unit ${p.unit} · ${label(p.system)}`).slice(0, 44), { x, y: y - ph - 10, size: 7.5, font: bold, color: DARK });
      page.drawText(safe(`${fmtDate(p.t, tz)}${p.by ? ' · ' + p.by : ''}`).slice(0, 48), { x, y: y - ph - 20, size: 7, font, color: GRAY });
      col++; if (col === 3) { col = 0; y -= ph + 32; }
    }
    if (col) y -= ph + 32;
  } else { section('Progress photos this week'); page.drawText('No photos were added this week.', { x: M + 10, y, size: 10, font, color: GRAY }); y -= 16; }

  pdf.getPages().forEach((p, k, arr) => { const t = safe(`Generated automatically by the Aireko QA/QC System · ${g.name} · Page ${k + 1} of ${arr.length}`); p.drawText(t, { x: (W - font.widthOfTextAtSize(t, 7)) / 2, y: 14, size: 7, font, color: GRAY }); });
  const bytes = await pdf.save();
  await cachePut(pdfKey, bytes, 'application/pdf');
  { const b64 = Buffer.from(bytes).toString('base64'); return { subject, html, text, pdf: b64, filename, ...(() => { const a = attach(b64, filename, inc, extras); return { attachments: a.list, parts: a.parts }; })(), counts: vars, snapshot: g.current, errors: extras.filter(x => x.error).map(x => `${x.key}: ${x.error}`) }; }
}

const MAX_PDF = Number(process.env.FI_MAX_PDF || 20_000_000);
export async function buildProgressReport(projectId, settings, now = new Date(), only = null) {
  let r;
  for (const base of [{ px: 700, maxPhotos: MAX_PHOTOS }, { px: 520, maxPhotos: 18 }, { px: 400, maxPhotos: 12 }, { px: 300, maxPhotos: 6 }]) {
    r = await buildOnce(projectId, settings, now, { ...base, only });
    if (r.attachments.reduce((n, a) => n + a.content.length * 0.75, 0) <= MAX_PDF) break;
  }
  return r;
}

// Projects whose weekly progress report is due now (their day, at or after their time, not sent in the last 2 days).
export async function collectDueProgress(now = new Date()) {
  const rows = await rest('/rest/v1/progress_report_settings?enabled=eq.true&select=*') || [];
  const due = [];
  for (const s of rows) {
    try {
      const local = localParts(now, s.timezone || 'America/New_York');
      const [hh, mm] = String(s.send_time || '18:00').split(':').map(Number);
      if (local.weekday !== Number(s.weekday) || local.hour * 60 + local.minute < hh * 60 + (mm || 0)) continue;
      if (s.last_sent_at && now.getTime() - Date.parse(s.last_sent_at) < 2 * DAY) continue;
      const to = String(s.recipients || '').split(/[,;\s]+/).filter(e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
      if (!to.length) continue;
      const scheduled = new Date(Math.floor((now.getTime() - (local.hour * 60 + local.minute - (hh * 60 + (mm || 0))) * 60000) / 60000) * 60000);
      // Build first with the previous snapshot, then mark as sent (so a retry never repeats a week) and store the new snapshot.
      const report = await buildProgressReport(s.project_id, s, scheduled);
      await rest(`/rest/v1/progress_report_settings?project_id=eq.${s.project_id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ last_sent_at: scheduled.toISOString(), last_snapshot: report.snapshot }) });
      due.push({ projectId: s.project_id, to, report });
    } catch (e) { console.error('progress report failed', s.project_id, e.message); }
  }
  return due;
}

export async function runScheduledProgress(now = new Date()) {
  if (!process.env.RESEND_API_KEY) return [{ skipped: 'no RESEND_API_KEY' }];
  if (!process.env.FI_RELAY_TO && process.env.FI_FLOW_KEY) return [{ skipped: 'sent by Power Automate' }];
  const results = [];
  for (const d of await collectDueProgress(now)) {
    try { if (process.env.FI_RELAY_TO) await relayReport(d.projectId, d.to, d.report); else await sendReport(d.to, d.report); results.push({ project: d.projectId, sent: d.to.length }); }
    catch (e) { console.error('progress report send failed', d.projectId, e.message); results.push({ project: d.projectId, error: e.message }); }
  }
  return results;
}
