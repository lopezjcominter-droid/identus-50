// Weekly Field Issues report: PDF (pdf-lib) + e-mail (Resend). One project at a time.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { rest } from '../digest/core.mjs';
import jpeg from 'jpeg-js';
import { createHash } from 'node:crypto';

const RESEND_KEY = process.env.RESEND_API_KEY || '';
const APP_URL = process.env.APP_URL || 'https://identus-50.netlify.app';
const SENDER = 'Aireko QA/QC Automated System';
const fromAddress = () => {
  const raw = process.env.FI_REPORT_FROM || process.env.NOTIFY_FROM || 'onboarding@resend.dev';
  const m = raw.match(/<([^>]+)>/); return `${SENDER} <${m ? m[1] : raw.trim()}>`;
};
const DAY = 86400000;
const CONFIDENTIAL = 'The information contained in this e-mail may be privileged, confidential, and protected from disclosure. If you are not the intended recipient, you are hereby notified that any dissemination, distribution or duplication of this communication is strictly prohibited. If you have received this communication in error, please notify the sender immediately and delete all copies.';
const COMPANY = ['AIREKO ENERGY GROUP US', '2415 W Sand Lake Road Ste E', 'Orlando, Florida 32809', '407-706-2800 | 407-595-9467', 'www.airekoenergygroup.com'];
const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Standard PDF fonts only know Latin-1 (+ a few signs): replace anything else.
const safe = v => String(v ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E -ÿ–—•]/g, '');
const fmtDate = (d, tz) => new Date(d).toLocaleDateString('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' });

export function localParts(date, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map(x => [x.type, x.value]));
  return { weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

export async function loadReportSettings(projectId) {
  const [row] = await rest(`/rest/v1/field_issue_report_settings?project_id=eq.${projectId}&select=*`);
  return row || null;
}

const imageCache = new Map();
// Storage cache (bucket identus-files, folder cache/): resized photos and finished PDFs are kept so the
// next preview / test / weekly send does not download and resize every photo again.
const SB_URL = process.env.SUPABASE_URL || 'https://kihsukzcbohmxovbyisi.supabase.co';
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const sha1 = v => createHash('sha1').update(String(v)).digest('hex');
async function cacheGet(path) {
  if (!SB_KEY) return null;
  try { const r = await fetch(`${SB_URL}/storage/v1/object/identus-files/cache/${path}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` }, signal: AbortSignal.timeout(5000) }); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; } catch (_) { return null; }
}
async function cachePut(path, bytes, type) {
  if (!SB_KEY) return;
  try { await fetch(`${SB_URL}/storage/v1/object/identus-files/cache/${path}`, { method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': type, 'x-upsert': 'true' }, body: bytes, signal: AbortSignal.timeout(8000) }); } catch (_) {}
}
// Photos use the small copy the app saves beside each one (name_t.jpg), so the e-mail stays small; full size if there is none.
const thumbOf = url => (/\/storage\/v1\/object\/public\/.+\.jpe?g$/i.test(url) && !/_t\.jpg$/i.test(url) ? url.replace(/\.jpe?g$/i, '_t.jpg') : null);
// Big JPEGs without a small copy are shrunk here (max 900 px, quality 60).
function shrink(img, maxPx = 900) {
  if (img.png || img.buf.length < 40_000) return img;
  try {
    const src = jpeg.decode(img.buf, { useTArray: true, maxMemoryUsageInMB: 512 });
    const k = Math.min(1, maxPx / Math.max(src.width, src.height)); if (k >= 1) return img;
    const w = Math.max(1, Math.round(src.width * k)), h = Math.max(1, Math.round(src.height * k));
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) { const sy = Math.min(src.height - 1, Math.floor(y / k)); for (let x = 0; x < w; x++) { const sx = Math.min(src.width - 1, Math.floor(x / k)); const si = (sy * src.width + sx) * 4, di = (y * w + x) * 4; out[di] = src.data[si]; out[di + 1] = src.data[si + 1]; out[di + 2] = src.data[si + 2]; out[di + 3] = 255; } }
    return { buf: new Uint8Array(jpeg.encode({ data: out, width: w, height: h }, 62).data), png: false };
  } catch (_) { return img; }
}
const rawCache = new Map();
function fetchRaw(url) {
  if (!rawCache.has(url)) rawCache.set(url, (async () => { const t = thumbOf(url); return (t && await fetchJpegNow(t)) || await fetchJpegNow(url); })());
  return rawCache.get(url);
}
let PHOTO_PX = 900;
function fetchJpeg(url) {
  const key = PHOTO_PX + '|' + url;
  const px = PHOTO_PX;
  if (!imageCache.has(key)) imageCache.set(key, (async () => {
    const path = `fi-photos/${sha1(url)}_${px}.jpg`;
    const hit = await cacheGet(path); if (hit && hit.length > 100) return { buf: hit, png: false };
    const img = await fetchRaw(url); if (!img) return null;
    const small = shrink(img, px); if (!small.png) await cachePut(path, small.buf, 'image/jpeg');
    return small;
  })());
  return imageCache.get(key);
}
async function fetchJpegNow(url) {
  try {
    // Private bucket: read identus-files objects with the service key.
    const m = String(url).match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/identus-files\/([^?#]+)/);
    const r = m && SB_KEY
      ? await fetch(`${SB_URL}/storage/v1/object/identus-files/${m[1]}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` }, signal: AbortSignal.timeout(6000) })
      : await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const type = r.headers.get('content-type') || ''; const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > 12_000_000) return null;
    return { buf, png: /png/.test(type) || (buf[0] === 0x89 && buf[1] === 0x50) };
  } catch (_) { return null; }
}

async function buildReportOnce(projectId, settings, now, opts) {
  const tz = settings?.timezone || 'America/New_York';
  const [project] = await rest(`/rest/v1/projects?id=eq.${projectId}&select=name`);
  const name = project?.name || 'Project';
  const all = await rest(`/rest/v1/field_issues?project_id=eq.${projectId}&select=*&order=created_at.asc`) || [];
  // Window of "this week": since the previous scheduled report was sent (so nothing is repeated, even when
  // someone asks for a report mid-week). First report ever: last 7 days.
  const lastSent = Date.parse(settings?.last_sent_at || '');
  const weekAgo = Number.isFinite(lastSent) ? Math.min(now.getTime(), lastSent) : now.getTime() - 7 * DAY;
  const open = all.filter(i => i.status !== 'resolved');
  const daysOpen = i => Math.floor((now.getTime() - Date.parse(i.created_at)) / DAY);
  const old = open.filter(i => daysOpen(i) > 7);
  const resolvedWeek = all.filter(i => i.status === 'resolved' && i.resolved_at && Date.parse(i.resolved_at) >= weekAgo);
  const newWeek = all.filter(i => Date.parse(i.created_at) >= weekAgo);
  const date = fmtDate(now, tz);
  const vars = { project: name, date, resolved_week: resolvedWeek.length, open_count: open.length, old_count: old.length, contact_email: settings?.sender_title || 'your Aireko project manager', total: all.length };
  const fill = t => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  const subject = fill(settings?.subject || '{project} – Weekly Field Issues Report | Week Ending {date}');
  const text = fill(settings?.body || '');
  // Plain Outlook look (like an Aireko e-mail): text first, signature with the AEG logo at the end.
  const para = p => {
    const lines = p.split('\n');
    if (lines.every(l => /^\s*[•\-]\s+/.test(l))) return `<ul style="margin:0 0 12px 18px;padding:0">${lines.map(l => `<li style="margin:0 0 2px">${esc(l.replace(/^\s*[•\-]\s+/, ''))}</li>`).join('')}</ul>`;
    return `<p style="margin:0 0 12px">${lines.map(esc).join('<br>')}</p>`;
  };
  const [rawMain, notice] = text.split(/\n\s*\n(?=This is an automated message)/);
  const mainText = rawMain.replace(/\s*Aireko QA\/QC Automated System\s*$/, '');
  // IDSTART-7Q: the relay flow keeps only what follows this marker (drops notes Outlook adds on top).
  const html = `<span style="display:none;font-size:0;color:transparent">IDSTART-7Q</span><div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;color:#000">
    ${mainText.trim().split(/\n{2,}/).map(para).join('')}
    <p style="margin:16px 0 0;font-size:10pt;line-height:1.35">Aireko QA/QC Automated System<br><b>${COMPANY[0]}</b><br>${COMPANY[1]}<br>${COMPANY[2]}<br>${COMPANY[3].replace(' | ', '<br>')}<br><a href="https://www.airekoenergygroup.com" style="color:#0563C1">${COMPANY[4]}</a></p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 0;border-collapse:collapse"><tr>
      <td style="vertical-align:middle;padding:0 10px 0 0"><img src="${APP_URL}/assets/aeg-logo.png" alt="AEG Aireko Energy Group" height="44" style="height:44px;width:auto;border:0;display:block"></td>
      <td style="vertical-align:middle;border-left:1px solid #9CA3AF;padding:0 0 0 10px"><img src="${APP_URL}/assets/abc-top-performers-2025.png" alt="ABC 2025 Top Performers" height="60" style="height:60px;width:auto;border:0;display:block"></td>
    </tr></table>
    ${notice ? `<p style="margin:14px 0 0;font-size:8.5pt;color:#555">${esc(notice.trim())}</p>` : ''}
    <p style="margin:6px 0 0;font-size:7.5pt;color:#9CA3AF;line-height:1.35">${esc(CONFIDENTIAL)}</p>
  </div>`;
  const textFull = `${text}\n\n--\n${COMPANY.join('\n')}\n\n${CONFIDENTIAL}`;

  // ---------- PDF ----------
  // Download every photo at once (one by one was too slow for big projects).
  PHOTO_PX = opts.px;
  const filename0 = `${name.replace(/[^\w]+/g, '_')}_Field_Issues_${new Date(now).toISOString().slice(0, 10)}.pdf`;
  const pdfKey = `fi-reports/${projectId}/${sha1(JSON.stringify({ v: 6, opts, date, tz, all, weekAgo }))}.pdf`;
  const cachedPdf = await cacheGet(pdfKey);
  if (cachedPdf && cachedPdf.length > 500) return { subject, html, text: textFull, pdf: Buffer.from(cachedPdf).toString('base64'), filename: filename0, counts: vars, cached: true };
  const photoUrls = opts.perIssue ? [...open.flatMap(i => (i.photos || []).slice(0, opts.perIssue)), ...resolvedWeek.flatMap(i => (i.resolution_photos || []).slice(0, opts.perIssue))] : []; // resolved items show their proof photos
  for (let k = 0; k < photoUrls.length; k += 12) await Promise.all(photoUrls.slice(k, k + 12).map(fetchJpeg));
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 36; const BLUE = rgb(0.043, 0.325, 0.58), GRAY = rgb(0.39, 0.45, 0.55), DARK = rgb(0.06, 0.09, 0.16), RED = rgb(0.86, 0.15, 0.15), GREEN = rgb(0.09, 0.64, 0.29), AMBER = rgb(0.85, 0.47, 0.02);
  let page, y;
  let logo = null; try { const l = await fetchJpeg(`${APP_URL}/assets/aeg-logo.png`); if (l) logo = await pdf.embedPng(l.buf); } catch (_) {}
  const newPage = () => {
    page = pdf.addPage([W, H]); y = H - M;
    if (logo) { const h = 40, w = logo.width * h / logo.height; page.drawImage(logo, { x: M, y: y - h, width: w, height: h }); }
    page.drawText('QA/QC Automated System', { x: M, y: y - 52, size: 8, font, color: GRAY });
    page.drawText(safe(`Report date: ${date}`), { x: W - M - font.widthOfTextAtSize(`Report date: ${date}`, 9), y: y - 14, size: 9, font, color: GRAY });
    const wk = `Week of ${fmtDate(weekAgo, tz)} – ${date}`; page.drawText(safe(wk), { x: W - M - font.widthOfTextAtSize(safe(wk), 9), y: y - 27, size: 9, font, color: GRAY });
    page.drawRectangle({ x: M, y: y - 60, width: W - 2 * M, height: 2.5, color: BLUE });
    y -= 76;
  };
  const need = h => { if (y - h < M + 40) newPage(); };
  const wrap = (t, size, f, width) => { const words = safe(t).split(/\s+/); const lines = []; let line = ''; for (const w of words) { const test = line ? line + ' ' + w : w; if (f.widthOfTextAtSize(test, size) > width && line) { lines.push(line); line = w; } else line = test; } if (line) lines.push(line); return lines; };
  newPage();
  page.drawText('Weekly Field Issues Report', { x: M, y, size: 18, font: bold, color: DARK }); y -= 16;
  page.drawText(safe(`Project: ${name}`), { x: M, y, size: 10, font, color: GRAY }); y -= 22;
  const kpis = [[open.length, 'Open issues', RED], [old.length, 'Open more than 7 days', RED], [resolvedWeek.length, 'Resolved this week', GREEN], [newWeek.length, 'New this week', DARK]];
  const kw = (W - 2 * M - 24) / 4;
  kpis.forEach(([n, label, c], k) => { const x = M + k * (kw + 8); page.drawRectangle({ x, y: y - 46, width: kw, height: 46, borderColor: rgb(0.89, 0.91, 0.94), borderWidth: 1 }); page.drawText(String(n), { x: x + 8, y: y - 24, size: 18, font: bold, color: c }); page.drawText(label, { x: x + 8, y: y - 38, size: 8, font, color: DARK }); });
  y -= 62;
  const table = (x, title, rows, width) => { let yy = y; page.drawRectangle({ x, y: yy - 14, width, height: 14, color: rgb(0.945, 0.96, 0.976) }); page.drawText(title.toUpperCase(), { x: x + 4, y: yy - 10, size: 7, font: bold, color: GRAY }); page.drawText('COUNT', { x: x + width - 40, y: yy - 10, size: 7, font: bold, color: GRAY }); yy -= 14; rows.forEach(([a, b]) => { page.drawText(safe(a), { x: x + 4, y: yy - 11, size: 9, font, color: DARK }); page.drawText(String(b), { x: x + width - 40, y: yy - 11, size: 9, font, color: DARK }); yy -= 15; page.drawLine({ start: { x, y: yy + 1 }, end: { x: x + width, y: yy + 1 }, thickness: 0.5, color: rgb(0.89, 0.91, 0.94) }); }); return y - yy; };
  // Aging in steps of 7 days: 0-7, 8-14, 15-21, 22-28, 29+.
  const aging = [[0, 7], [8, 14], [15, 21], [22, 28]].map(([lo, hi]) => [`${lo}–${hi} days`, open.filter(i => daysOpen(i) >= lo && daysOpen(i) <= hi).length]);
  aging.push(['29+ days', open.filter(i => daysOpen(i) >= 29).length]);
  const types = [...new Set(open.map(i => i.issue_type))].map(t => [t, open.filter(i => i.issue_type === t).length]).sort((a, b) => b[1] - a[1]);
  const half = (W - 2 * M - 12) / 2;
  const h1 = table(M, 'Aging (open)', aging, half), h2 = table(M + half + 12, 'Open by type', types.length ? types : [['None', 0]], half);
  y -= Math.max(h1, h2) + 16;
  const section = t => { page.drawText(t, { x: M, y, size: 12, font: bold, color: BLUE }); page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.7, color: rgb(0.8, 0.84, 0.88) }); y -= 18; };
  const nPhotos = (i, resolved) => Math.min(((resolved ? i.resolution_photos : i.photos) || []).length || 0, opts.perIssue);
  const photoRow = async (urls, ph) => {
    const list = (urls || []).slice(0, opts.perIssue); if (!list.length) return;
    const pw = (W - 2 * M - 30) / 3; let x = M + 10;
    for (const u of list) { const img = await fetchJpeg(u); if (!img) continue; try { const e = img.png ? await pdf.embedPng(img.buf) : await pdf.embedJpg(img.buf); const s = Math.min(pw / e.width, ph / e.height); page.drawImage(e, { x: x + (pw - e.width * s) / 2, y: y - ph + (ph - e.height * s) / 2, width: e.width * s, height: e.height * s }); } catch (_) {} x += pw + 5; }
    y -= ph + 6;
  };
  const descOf = i => wrap(i.description || 'No description', 10, bold, W - 2 * M - 20);
  const fixOf = i => wrap(`Corrective action: ${i.resolution_note || ''}`, 9, font, W - 2 * M - 30);
  // Height of one item (header, description, reporter, corrective action, photo row, gap) for a given photo-row height.
  const blockH = (i, resolved, ph) => 24 + descOf(i).length * 12 + 10 + (resolved ? fixOf(i).length * 11 + 12 : 0) + (nPhotos(i, resolved) ? ph + 6 : 0) + 10 + 2;
  const issueBlock = async (i, n, resolved, ph) => {
    const desc = descOf(i);
    const top = y; const bar = resolved ? GREEN : RED;
    let x = M + 10;
    if (n) { page.drawRectangle({ x, y: y - 11, width: 16, height: 12, color: BLUE }); page.drawText(String(n), { x: x + 4, y: y - 9, size: 8, font: bold, color: rgb(1, 1, 1) }); x += 22; }
    page.drawText(safe(`Unit ${i.apt}`), { x, y: y - 9, size: 10, font: bold, color: DARK }); x += bold.widthOfTextAtSize(safe(`Unit ${i.apt}`), 10) + 8;
    const loc = safe([i.building, i.floor].filter(Boolean).join(' · ')); page.drawText(loc, { x, y: y - 9, size: 9, font, color: GRAY }); x += font.widthOfTextAtSize(loc, 9) + 8;
    page.drawText(safe(i.issue_type), { x, y: y - 9, size: 8, font, color: rgb(0.57, 0.25, 0.05) });
    const tag = resolved ? `Resolved ${fmtDate(i.resolved_at, tz)}` : `${daysOpen(i)} days open`; const tc = resolved ? GREEN : daysOpen(i) > 7 ? RED : daysOpen(i) > 3 ? AMBER : GRAY;
    const tw = bold.widthOfTextAtSize(tag, 8) + 12; page.drawRectangle({ x: W - M - tw - 6, y: y - 12, width: tw, height: 13, color: tc }); page.drawText(tag, { x: W - M - tw, y: y - 9, size: 8, font: bold, color: rgb(1, 1, 1) });
    y -= 24; desc.forEach(l => { page.drawText(l, { x: M + 10, y, size: 10, font: bold, color: DARK }); y -= 12; });
    page.drawText(safe(`Reported by ${i.created_by_name || '-'} · ${fmtDate(i.created_at, tz)}`), { x: M + 10, y, size: 8, font, color: GRAY }); y -= 10;
    if (!resolved) await photoRow(i.photos, ph);
    else {
      fixOf(i).forEach(l => { page.drawText(l, { x: M + 14, y: y - 2, size: 9, font, color: rgb(0.09, 0.4, 0.2) }); y -= 11; });
      page.drawText(safe(`Closed by ${i.resolved_by_name || '-'}`), { x: M + 14, y: y - 2, size: 8, font, color: GRAY }); y -= 12;
      await photoRow(i.resolution_photos, ph);
    }
    if (top > y) page.drawRectangle({ x: M, y: y + 2, width: 3, height: Math.min(top - y - 2, H), color: bar });
    y -= 10;
  };
  // Layout: every item is kept whole on one page, section titles stay with their first item, and the
  // free space left at the bottom of each page is used to enlarge the photos (and spread the items) so no page ends with a big gap.
  const PH0 = 105, PH_MAX = 150, BOTTOM = M + 40;
  const flow = [{ kind: 'section', t: 'Open issues (oldest first)', h: 24 }];
  if (!open.length) flow.push({ kind: 'text', t: 'No open issues.', h: 16 }); else open.forEach((i, k) => flow.push({ kind: 'issue', i, n: k + 1, resolved: false }));
  flow.push({ kind: 'section', t: 'Resolved this week', h: 24 });
  if (!resolvedWeek.length) flow.push({ kind: 'text', t: 'No issues resolved this week.', h: 16 }); else resolvedWeek.forEach(i => flow.push({ kind: 'issue', i, n: 0, resolved: true }));
  flow.forEach(f => { if (f.kind === 'issue') f.h = blockH(f.i, f.resolved, PH0); });
  const pages = []; let cur = { items: [], y0: y, free: y - BOTTOM };
  flow.forEach((f, k) => {
    const need0 = f.h + (f.kind === 'section' && flow[k + 1] ? flow[k + 1].h : 0);
    if (cur.items.length && cur.free < need0) { pages.push(cur); cur = { items: [], y0: H - M - 76, free: H - M - 76 - BOTTOM }; }
    cur.items.push(f); cur.free -= f.h;
  });
  pages.push(cur);
  for (let pi = 0; pi < pages.length; pi++) {
    const pg = pages[pi]; if (pi > 0) newPage();
    let add = 0, gap = 0;
    if (pi < pages.length - 1) {
      const ph = pg.items.filter(f => f.kind === 'issue' && nPhotos(f.i, f.resolved));
      let left = pg.free;
      if (ph.length) { add = Math.min(left / ph.length, PH_MAX - PH0); left -= add * ph.length; }
      gap = Math.min(Math.max(left, 0) / pg.items.length, 24);
    }
    for (const f of pg.items) {
      if (f.kind === 'section') section(f.t);
      else if (f.kind === 'text') { page.drawText(f.t, { x: M + 10, y, size: 10, font, color: GRAY }); y -= 16; }
      else await issueBlock(f.i, f.n, f.resolved, PH0 + add);
      y -= gap;
    }
  }
  pdf.getPages().forEach((p, k, arr) => { const t = safe(`Generated automatically by the Aireko QA/QC System · ${name} · Page ${k + 1} of ${arr.length}`); p.drawText(t, { x: (W - font.widthOfTextAtSize(t, 7)) / 2, y: 14, size: 7, font, color: GRAY }); const c = safe(`${COMPANY[0]} · ${COMPANY[1]}, ${COMPANY[2]} · ${COMPANY[3]} · ${COMPANY[4]}`); p.drawText(c, { x: (W - font.widthOfTextAtSize(c, 7)) / 2, y: 24, size: 7, font, color: GRAY }); wrap(CONFIDENTIAL, 6, font, W - 2 * M).forEach((l, k) => p.drawText(l, { x: M, y: 50 - k * 7, size: 6, font, color: rgb(0.75, 0.78, 0.82) })); });
  if (!opts.perIssue) pdf.getPages().forEach(p => { const t = opts.forEmail ? 'Photos of each item are available in Identus 50 (Field Issues > Export PDF): ' + APP_URL : 'Photos are not included because of their size. See them in Identus 50: ' + APP_URL; p.drawText(t, { x: (W - font.widthOfTextAtSize(t, 7)) / 2, y: 34, size: 7, font, color: GRAY }); });
  const bytes = await pdf.save();
  await cachePut(pdfKey, bytes, 'application/pdf');
  const filename = `${name.replace(/[^\w]+/g, '_')}_Field_Issues_${new Date(now).toISOString().slice(0, 10)}.pdf`;
  return { subject, html, text: textFull, pdf: Buffer.from(bytes).toString('base64'), filename, counts: vars };
}

export async function sendReport(to, report) {
  if (!RESEND_KEY) throw new Error('RESEND_API_KEY is not configured in Netlify');
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: fromAddress(), to, subject: report.subject, html: report.html, text: report.text, attachments: report.attachments || [{ filename: report.filename, content: report.pdf }] }) });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

// Keeps every photo (up to 3 per issue), only smaller as the report grows; under ~20 MB (FI_MAX_PDF) so Outlook always accepts it, however many issues there are:
// first 2 photos per issue at 800 px, then 1 at 600/450 px, then no photos (with a link).
const MAX_PDF = Number(process.env.FI_MAX_PDF || 20_000_000);
export async function buildReport(projectId, settings, now = new Date(), { forEmail = false } = {}) {
  let r;
  for (const opts of [{ px: 560, perIssue: 3 }, { px: 440, perIssue: 3 }, { px: 360, perIssue: 3 }, { px: 300, perIssue: 3 }]) {
    r = await buildReportOnce(projectId, settings, now, opts);
    if (r.pdf.length * 0.75 <= MAX_PDF) return r;
  }
  return r;
}

// Projects whose weekly report is due now (their day, at or after their time, not sent in the last 2 days).
// The job runs every few minutes, so a report goes out within minutes of its scheduled time.
// Each one is marked as sent before it is returned, so a retry never sends twice.
export async function collectDueReports(now = new Date()) {
  const rows = await rest('/rest/v1/field_issue_report_settings?enabled=eq.true&select=*') || [];
  const due = [];
  for (const s of rows) {
    try {
      const local = localParts(now, s.timezone || 'America/New_York');
      const [hh, mm] = String(s.send_time || '18:00').split(':').map(Number);
      if (local.weekday !== Number(s.weekday) || local.hour * 60 + local.minute < hh * 60 + (mm || 0)) continue;
      if (s.last_sent_at && now.getTime() - Date.parse(s.last_sent_at) < 2 * DAY) continue;
      const to = String(s.recipients || '').split(/[,;\s]+/).filter(e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
      if (!to.length) continue;
      // The report is stamped with the scheduled moment (e.g. Friday 6:00 pm), not the moment this job happened to run,
      // so every week covers exactly "previous scheduled time -> this scheduled time": nothing repeated, nothing lost.
      const scheduled = new Date(Math.floor((now.getTime() - (local.hour * 60 + local.minute - (hh * 60 + (mm || 0))) * 60000) / 60000) * 60000);
      await rest(`/rest/v1/field_issue_report_settings?project_id=eq.${s.project_id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ last_sent_at: scheduled.toISOString() }) });
      const report = await buildReport(s.project_id, s, scheduled, { forEmail: true });
      due.push({ projectId: s.project_id, to, report });
    } catch (e) { console.error('fi report failed', s.project_id, e.message); }
  }
  return due;
}

// Relay mode (no company domain): Identus e-mails each report to ONE Aireko mailbox (FI_RELAY_TO, the
// Resend account owner), and a standard Power Automate flow in that mailbox re-sends it to the project's
// recipients. The subject carries the tag, the recipients and a check code the flow verifies.
const RELAY_TO = process.env.FI_RELAY_TO || '';
const relayCode = projectId => createHash('sha256').update(String(process.env.FI_FLOW_KEY || '') + '|' + projectId).digest('hex').slice(0, 10);
export async function relayReport(projectId, to, report) {
  const subject = `[IDENTUS-FI] ${report.subject} ||to:${to.join(';')}||code:${relayCode(projectId)}`;
  await sendReport([RELAY_TO], { ...report, subject });
}

// Netlify schedule: relay mode when FI_RELAY_TO is set; otherwise direct Resend (needs a verified domain);
// with only FI_FLOW_KEY, Power Automate pulls the reports itself.
export async function runScheduledReports(now = new Date()) {
  if (!RESEND_KEY) return [{ skipped: 'no RESEND_API_KEY' }];
  if (!RELAY_TO && process.env.FI_FLOW_KEY) return [{ skipped: 'sent by Power Automate' }];
  const results = [];
  for (const d of await collectDueReports(now)) {
    try { if (RELAY_TO) await relayReport(d.projectId, d.to, d.report); else await sendReport(d.to, d.report); results.push({ project: d.projectId, sent: d.to.length, relay: !!RELAY_TO }); }
    catch (e) { console.error('fi report send failed', d.projectId, e.message); results.push({ project: d.projectId, error: e.message }); }
  }
  return results;
}

// Shared with the weekly Progress Report (progressreport/core.mjs).
export const setPhotoPx = px => { PHOTO_PX = px; };
export { esc, safe, fmtDate, fetchJpeg, cacheGet, cachePut, sha1, COMPANY, CONFIDENTIAL, APP_URL, DAY };
