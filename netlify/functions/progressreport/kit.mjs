// Small PDF toolkit shared by the weekly reports (same look as the Field Issues report).
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';
import { safe, fmtDate, fetchJpeg, APP_URL } from '../fireport/core.mjs';

// Deep link into the app: ?project=…&go=unit|punch|official|quantity&apt=…&b=…&f=…&tab=…&id=…
export const appLink = (projectId, params) => `${APP_URL}/?${new URLSearchParams({ project: projectId, ...params }).toString()}`;
export const C = { BLUE: rgb(0.043, 0.325, 0.58), GRAY: rgb(0.39, 0.45, 0.55), DARK: rgb(0.06, 0.09, 0.16), RED: rgb(0.86, 0.15, 0.15), GREEN: rgb(0.09, 0.64, 0.29), AMBER: rgb(0.85, 0.47, 0.02), LINE: rgb(0.89, 0.91, 0.94), HEAD: rgb(0.945, 0.96, 0.976), LINK: rgb(0.02, 0.37, 0.76) };
const W = 612, H = 792, M = 36;

export async function createDoc({ title, project, tz, now, since }) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo = null; try { const l = await fetchJpeg(`${APP_URL}/assets/aeg-logo.png`); if (l) logo = await pdf.embedPng(l.buf); } catch (_) {}
  const date = fmtDate(now, tz); const wk = `Week of ${fmtDate(since, tz)} – ${date}`;
  const d = { pdf, font, bold, page: null, y: 0, W, H, M };
  d.newPage = () => {
    const page = d.page = pdf.addPage([W, H]); let y = H - M;
    if (logo) { const h = 40, w = logo.width * h / logo.height; page.drawImage(logo, { x: M, y: y - h, width: w, height: h }); }
    page.drawText('QA/QC Automated System', { x: M, y: y - 52, size: 8, font, color: C.GRAY });
    const rd = safe(`Report date: ${date}`); page.drawText(rd, { x: W - M - font.widthOfTextAtSize(rd, 9), y: y - 14, size: 9, font, color: C.GRAY });
    page.drawText(safe(wk), { x: W - M - font.widthOfTextAtSize(safe(wk), 9), y: y - 27, size: 9, font, color: C.GRAY });
    page.drawRectangle({ x: M, y: y - 60, width: W - 2 * M, height: 2.5, color: C.BLUE });
    d.y = y - 76;
  };
  // Underlined blue text that opens the app on the item (a PDF link annotation; no URL is shown).
  d.linkText = (t, x, y, size, f, url, color = C.LINK, page = d.page) => {
    const txt = safe(t); const w = f.widthOfTextAtSize(txt, size);
    page.drawText(txt, { x, y, size, font: f, color });
    page.drawLine({ start: { x, y: y - 1.5 }, end: { x: x + w, y: y - 1.5 }, thickness: 0.6, color });
    if (url) page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [x, y - 3, x + w, y + size], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) } })));
  };
  d.need = h => { if (d.y - h < M + 30) d.newPage(); };
  d.text = (t, x, size = 9, f = font, color = C.DARK) => d.page.drawText(safe(t), { x, y: d.y, size, font: f, color });
  d.wrap = (t, size, f, width) => { const words = safe(t).split(/\s+/); const lines = []; let line = ''; for (const w of words) { const test = line ? line + ' ' + w : w; if (f.widthOfTextAtSize(test, size) > width && line) { lines.push(line); line = w; } else line = test; } if (line) lines.push(line); return lines; };
  d.section = t => { d.need(60); d.page.drawText(safe(t), { x: M, y: d.y, size: 12, font: bold, color: C.BLUE }); d.page.drawLine({ start: { x: M, y: d.y - 4 }, end: { x: W - M, y: d.y - 4 }, thickness: 0.7, color: rgb(0.8, 0.84, 0.88) }); d.y -= 18; };
  // Progress bars: rows = [label, value, max, rightText?]; a final bold total line is drawn when total is given as [installed, takeoff].
  d.bars = (rows, total) => {
    const lw = 165, rw = 105, x0 = M + lw + 6, bw = W - M - rw - x0, bh = 9;
    const line = (lab, inst, take, strong, right) => {
      d.need(20); const f = strong ? bold : font, p = take ? Math.round(100 * inst / take) : 0;
      let t = safe(lab); while (t.length > 1 && f.widthOfTextAtSize(t, 8.5) > lw) t = t.slice(0, -1);
      d.page.drawText(t, { x: M + 4, y: d.y - 8, size: 8.5, font: f, color: C.DARK });
      d.page.drawRectangle({ x: x0, y: d.y - 9, width: bw, height: bh, color: C.HEAD });
      if (take && inst) d.page.drawRectangle({ x: x0, y: d.y - 9, width: Math.max(1.5, bw * Math.min(1, inst / take)), height: bh, color: C.BLUE });
      const pr = take ? 100 * inst / take : 0; const r = safe(right || (pr > 0 && pr < 0.1 ? `${pr.toFixed(2)}%` : `${pr > 0 && pr < 10 ? pr.toFixed(1) : Math.round(pr)}%`));
      d.page.drawText(r, { x: W - M - f.widthOfTextAtSize(r, 8), y: d.y - 8, size: 8, font: f, color: C.DARK });
      d.y -= 18;
    };
    rows.forEach(([l, i, t, right]) => line(l, i, t, false, right));
    if (total) { d.page.drawLine({ start: { x: M, y: d.y + 6 }, end: { x: W - M, y: d.y + 6 }, thickness: 0.5, color: C.LINE }); line('Total', total[0], total[1], true); }
    d.y -= 14;
  };
  d.note = t => { d.need(18); d.page.drawText(safe(t), { x: M + 10, y: d.y, size: 10, font, color: C.GRAY }); d.y -= 16; };
  d.heading = () => { d.newPage(); d.page.drawText(safe(title), { x: M, y: d.y, size: 18, font: bold, color: C.DARK }); d.y -= 16; d.page.drawText(safe(`Project: ${project}`), { x: M, y: d.y, size: 10, font, color: C.GRAY }); d.y -= 22; };
  d.kpis = list => {
    const kw = (W - 2 * M - 24) / 4;
    list.forEach(([n, l, c], k) => { const x = M + k * (kw + 8); d.page.drawRectangle({ x, y: d.y - 46, width: kw, height: 46, borderColor: C.LINE, borderWidth: 1 }); d.page.drawText(safe(String(n)), { x: x + 8, y: d.y - 24, size: 18, font: bold, color: c || C.DARK }); d.page.drawText(safe(l).slice(0, 32), { x: x + 8, y: d.y - 38, size: 7, font, color: C.GRAY }); });
    d.y -= 64;
  };
  // cols: [{ h, w, align?, bold?, color?(row) }]; rows: arrays of strings.
  d.table = (cols, rows, { rowH = 15 } = {}) => {
    const total = cols.reduce((s, c) => s + c.w, 0); const scale = (W - 2 * M) / total;
    const xs = []; let acc = M; cols.forEach(c => { xs.push(acc); acc += c.w * scale; });
    const head = () => { d.need(40); d.page.drawRectangle({ x: M, y: d.y - 14, width: W - 2 * M, height: 14, color: C.HEAD }); cols.forEach((c, k) => d.page.drawText(safe(c.h).toUpperCase(), { x: xs[k] + 4, y: d.y - 10, size: 7, font: bold, color: C.GRAY })); d.y -= 14; };
    head();
    for (const r of rows) {
      if (d.y - rowH < M + 30) { d.newPage(); head(); }
      cols.forEach((c, k) => { const cell = r[k] ?? ''; const v = safe(typeof cell === 'object' ? cell.t : cell); const mw = c.w * scale - 8; let t = v; while (t.length > 1 && font.widthOfTextAtSize(t, 8.5) > mw) t = t.slice(0, -1); if (typeof cell === 'object' && cell.url) d.linkText(t, xs[k] + 4, d.y - 11, 8.5, c.bold ? bold : font, cell.url, cell.color || C.LINK); else d.page.drawText(t, { x: xs[k] + 4, y: d.y - 11, size: 8.5, font: c.bold ? bold : font, color: (c.color && c.color(r)) || C.DARK }); });
      d.y -= rowH; d.page.drawLine({ start: { x: M, y: d.y + 1 }, end: { x: W - M, y: d.y + 1 }, thickness: 0.5, color: C.LINE });
    }
    d.y -= 20;
  };
  // items: [{ img, cap1, cap2 }]
  d.photos = async items => {
    const pw = (W - 2 * M - 20) / 3, ph = 125; let col = 0;
    for (const p of items) {
      if (col === 0) d.need(ph + 34);
      const x = M + col * (pw + 10); const img = await fetchJpeg(p.img);
      d.page.drawRectangle({ x, y: d.y - ph, width: pw, height: ph, color: rgb(0.96, 0.97, 0.98) });
      if (img) { try { const e = img.png ? await pdf.embedPng(img.buf) : await pdf.embedJpg(img.buf); const s = Math.min(pw / e.width, ph / e.height); d.page.drawImage(e, { x: x + (pw - e.width * s) / 2, y: d.y - ph + (ph - e.height * s) / 2, width: e.width * s, height: e.height * s }); } catch (_) {} }
      d.page.drawText(safe(p.cap1).slice(0, 46), { x, y: d.y - ph - 10, size: 7.5, font: bold, color: C.DARK });
      d.page.drawText(safe(p.cap2 || '').slice(0, 50), { x, y: d.y - ph - 20, size: 7, font, color: C.GRAY });
      col++; if (col === 3) { col = 0; d.y -= ph + 32; }
    }
    if (col) d.y -= ph + 32;
  };
  d.finish = async name => {
    pdf.getPages().forEach((p, k, arr) => { const t = safe(`Generated automatically by the Aireko QA/QC System · ${project} · Page ${k + 1} of ${arr.length}`); p.drawText(t, { x: (W - font.widthOfTextAtSize(t, 7)) / 2, y: 14, size: 7, font, color: C.GRAY }); });
    return await pdf.save();
  };
  return d;
}
