// The weekly reports that go in the one weekly e-mail: Punch List, Inspections, Quantity, Official Final.
// Each builder gets ctx = { projectId, name, tz, now, since, g (gathered unit progress + photos), unitInfo, px, maxPhotos }
// and returns { key, filename, bytes, vars, lines } (lines = the summary bullets used in the e-mail).
import { rest } from '../digest/core.mjs';
import { fmtDate, fetchJpeg, setPhotoPx, DAY } from '../fireport/core.mjs';
import { rgb } from 'pdf-lib';
import { createDoc, C, appLink } from './kit.mjs';

const QUANTITY_SYSTEMS = ['Rough-In', 'Trim-Out', 'Fire Alarm', 'Data', 'Lighting']; // Wiring is left out of the Quantity report (it counts points, not cable)
const label = n => (n === 'Electric Panel' ? 'Electrical Panel / Load Center' : n);
const stamp = now => new Date(now).toISOString().slice(0, 10);
const fname = (name, kind, now) => `${name.replace(/[^\w]+/g, '_')}_${kind}_${stamp(now)}.pdf`;
async function restAll(path, pageSize = 500) {
  const out = [];
  for (let offset = 0; offset < 100000; offset += pageSize) {
    const rows = await rest(`${path}${path.includes('?') ? '&' : '?'}limit=${pageSize}&offset=${offset}`) || [];
    out.push(...rows); if (rows.length < pageSize) break;
  }
  return out;
}
const unitLabel = (ctx, id) => { const u = ctx.unitInfo.get(id); return u ? `${u.apt}` : String(id || '—').slice(0, 8); };
const T = x => (x && typeof x === 'object' ? x.t : x);
// Link to the unit in the app (tab = details tab: overview, inspections, …) or to a main tab.
const unitUrl = (ctx, id, tab = 'overview') => { const u = ctx.unitInfo.get(id); return u ? appLink(ctx.projectId, { go: 'unit', apt: u.apt, b: u.building, f: u.floor, tab }) : appLink(ctx.projectId, {}); };
const unitCell = (ctx, id, tab) => ({ t: unitLabel(ctx, id), url: unitUrl(ctx, id, tab) });
const unitWhere = (ctx, id) => { const u = ctx.unitInfo.get(id); return u ? [u.building, u.floor].filter(Boolean).join(' · ') : ''; };
const prefetch = async urls => { for (let k = 0; k < urls.length; k += 12) await Promise.all(urls.slice(k, k + 12).map(fetchJpeg)); };

// ---------------- Punch List ----------------
export async function punchReport(ctx) {
  const rows = await restAll(`/rest/v1/punch_list?project_id=eq.${ctx.projectId}&select=id,title,building_id,unit_id,priority,status,created_at,closed_at,closed_by,resolution,type,comment&order=created_at.asc`);
  const isClosed = r => !!r.closed_at || /^(closed|completed|done|resolved)$/i.test(String(r.status || ''));
  const open = rows.filter(r => !isClosed(r));
  const daysOpen = r => Math.floor((ctx.now.getTime() - Date.parse(r.created_at)) / DAY);
  const closedWeek = rows.filter(r => isClosed(r) && r.closed_at && Date.parse(r.closed_at) >= ctx.since);
  const newWeek = rows.filter(r => Date.parse(r.created_at) >= ctx.since);
  const old = open.filter(r => daysOpen(r) > 7);
  // Photos of the oldest open items (they live after a marker in the description).
  const withPhotos = open.slice(0, 18); const photosOf = new Map();
  for (const r of withPhotos) {
    try {
      const [row] = await rest(`/rest/v1/punch_list?id=eq.${r.id}&select=description`);
      const tail = String(row?.description || '').split('\u0001PHOTOS:')[1]; const list = tail ? JSON.parse(tail) : [];
      const urls = (Array.isArray(list) ? list : []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u)).slice(0, 3);
      if (urls.length) photosOf.set(r.id, urls);
    } catch (_) {}
  }
  setPhotoPx(ctx.px); await prefetch([...photosOf.values()].flat());
  const d = await createDoc({ title: 'Weekly Punch List Report', project: ctx.name, tz: ctx.tz, now: ctx.now, since: ctx.since });
  d.heading();
  d.kpis([[open.length, 'Open items', C.RED], [old.length, 'Open more than 7 days', C.RED], [closedWeek.length, 'Closed this week', C.GREEN], [newWeek.length, 'New this week', C.DARK]]);
  const aging = [[0, 7], [8, 14], [15, 21], [22, 28]].map(([lo, hi]) => [`${lo}–${hi} days`, String(open.filter(r => daysOpen(r) >= lo && daysOpen(r) <= hi).length)]);
  aging.push(['29+ days', String(open.filter(r => daysOpen(r) >= 29).length)]);
  d.section('Open items by age'); d.table([{ h: 'Age', w: 3 }, { h: 'Open items', w: 1 }], aging);
  const prios = [...new Set(open.map(r => r.priority || 'Medium'))].map(p => [p, String(open.filter(r => (r.priority || 'Medium') === p).length)]);
  if (prios.length) { d.section('Open items by priority'); d.table([{ h: 'Priority', w: 3 }, { h: 'Open items', w: 1 }], prios); }
  d.section('Open items (oldest first)');
  if (!open.length) d.note('No open items.');
  for (const r of open) {
    const photos = photosOf.get(r.id) || []; const desc = d.wrap(r.title || r.comment || 'No description', 9.5, d.bold, d.W - 2 * d.M - 20);
    d.need(30 + desc.length * 12 + (photos.length ? 105 : 0));
    const top = d.y; const age = daysOpen(r); const col = age > 7 ? C.RED : age > 3 ? C.AMBER : C.GRAY;
    d.linkText(`Unit ${unitLabel(ctx, r.unit_id)}`, d.M + 10, d.y - 9, 10, d.bold, unitUrl(ctx, r.unit_id));
    d.page.drawText(unitWhere(ctx, r.unit_id) + (r.type ? ` · ${r.type}` : '') + ` · ${r.priority || 'Medium'}`, { x: d.M + 70, y: d.y - 9, size: 8, font: d.font, color: C.GRAY });
    const tag = `${age} days open`; const tw = d.bold.widthOfTextAtSize(tag, 8) + 12; d.page.drawRectangle({ x: d.W - d.M - tw - 6, y: d.y - 12, width: tw, height: 13, color: col }); d.page.drawText(tag, { x: d.W - d.M - tw, y: d.y - 9, size: 8, font: d.bold, color: rgb(1, 1, 1) });
    d.y -= 24; const pUrl = appLink(ctx.projectId, { go: 'punch', id: r.id }); desc.forEach(l => { d.linkText(l, d.M + 10, d.y, 9.5, d.bold, pUrl, C.DARK); d.y -= 12; });
    if (photos.length) {
      const pw = (d.W - 2 * d.M - 30) / 3; let x = d.M + 10; const ph = 100;
      for (const u of photos) { const img = await fetchJpeg(u); if (!img) continue; try { const e = img.png ? await d.pdf.embedPng(img.buf) : await d.pdf.embedJpg(img.buf); const s = Math.min(pw / e.width, ph / e.height); d.page.drawImage(e, { x: x + (pw - e.width * s) / 2, y: d.y - ph + (ph - e.height * s) / 2, width: e.width * s, height: e.height * s }); } catch (_) {} x += pw + 5; }
      d.y -= ph + 6;
    }
    d.page.drawRectangle({ x: d.M, y: d.y + 2, width: 3, height: Math.max(4, top - d.y - 2), color: col }); d.y -= 10;
  }
  d.section('Closed this week');
  if (!closedWeek.length) d.note('No items closed this week.');
  else d.table([{ h: 'Unit', w: 1 }, { h: 'Item', w: 5 }, { h: 'Closed', w: 1.4 }, { h: 'By', w: 1.6 }], closedWeek.map(r => [unitCell(ctx, r.unit_id), { t: r.title || r.comment || '', url: appLink(ctx.projectId, { go: 'punch', id: r.id }), color: C.DARK }, fmtDate(r.closed_at, ctx.tz), r.closed_by || '']));
  const bytes = await d.finish();
  return { key: 'punch', filename: fname(ctx.name, 'Punch_List', ctx.now), bytes, vars: { punch_open: open.length, punch_old: old.length, punch_closed_week: closedWeek.length, punch_new_week: newWeek.length },
    lines: [`Punch List: ${open.length} open (${old.length} open more than 7 days), ${closedWeek.length} closed this week`] };
}

// ---------------- Inspections ----------------
export async function inspectionsReport(ctx) {
  const recs = await restAll(`/rest/v1/inspection_records?project_id=eq.${ctx.projectId}&select=unit_id,inspection_type_id,inspector_name,status,pass_count,fail_count,total_count,created_at&order=created_at.asc`);
  const types = new Map((await rest(`/rest/v1/inspection_types?project_id=eq.${ctx.projectId}&select=*`) || []).map(t => [t.id, t.name_en || t.name || t.code || 'Inspection']));
  const week = recs.filter(r => Date.parse(r.created_at) >= ctx.since);
  const failed = r => Number(r.fail_count || 0) > 0;
  const failedWeek = week.filter(failed);
  const latest = new Map(); recs.forEach(r => latest.set(`${r.unit_id}|${r.inspection_type_id}`, r));
  const openFails = [...latest.values()].filter(failed);
  const d = await createDoc({ title: 'Weekly Inspections Report', project: ctx.name, tz: ctx.tz, now: ctx.now, since: ctx.since });
  d.heading();
  d.kpis([[week.length, 'Inspections this week', C.DARK], [week.length - failedWeek.length, 'Passed this week', C.GREEN], [failedWeek.length, 'With failures this week', C.RED], [openFails.length, 'Units still failing (latest)', C.RED]]);
  const byType = [...new Set(week.map(r => r.inspection_type_id))].map(id => { const a = week.filter(r => r.inspection_type_id === id); const f = a.filter(failed).length; return [types.get(id) || 'Inspection', String(a.length), String(a.length - f), String(f)]; }).sort((a, b) => Number(b[1]) - Number(a[1]));
  d.section('This week by inspection type');
  if (!byType.length) d.note('No inspections were recorded this week.'); else d.table([{ h: 'Inspection', w: 5 }, { h: 'Done', w: 1 }, { h: 'Passed', w: 1 }, { h: 'Failed', w: 1 }], byType);
  d.section('Inspections this week');
  if (week.length) d.table([{ h: 'Unit', w: 1 }, { h: 'Location', w: 2.2 }, { h: 'Inspection', w: 3 }, { h: 'Inspector', w: 2 }, { h: 'Date', w: 1.4 }, { h: 'Result', w: 1.3, bold: true, color: r => (T(r[5]).startsWith('FAIL') ? C.RED : C.GREEN) }],
    week.slice().sort((a, b) => Number(failed(b)) - Number(failed(a)) || Date.parse(b.created_at) - Date.parse(a.created_at)).map(r => [unitCell(ctx, r.unit_id, 'inspections'), unitWhere(ctx, r.unit_id), types.get(r.inspection_type_id) || '', r.inspector_name || '', fmtDate(r.created_at, ctx.tz), { t: failed(r) ? `FAIL (${r.fail_count})` : 'PASS', url: unitUrl(ctx, r.unit_id, 'inspections'), color: failed(r) ? C.RED : C.GREEN }]));
  d.section('Still failing (latest result per unit and inspection)');
  if (!openFails.length) d.note('None.'); else d.table([{ h: 'Unit', w: 1 }, { h: 'Location', w: 2.2 }, { h: 'Inspection', w: 3 }, { h: 'Failed items', w: 1.3 }, { h: 'Last inspected', w: 1.6 }],
    openFails.sort((a, b) => Number(b.fail_count) - Number(a.fail_count)).map(r => [unitCell(ctx, r.unit_id, 'inspections'), unitWhere(ctx, r.unit_id), types.get(r.inspection_type_id) || '', String(r.fail_count), fmtDate(r.created_at, ctx.tz)]));
  const bytes = await d.finish();
  return { key: 'inspections', filename: fname(ctx.name, 'Inspections', ctx.now), bytes, vars: { insp_week: week.length, insp_failed_week: failedWeek.length, insp_still_failing: openFails.length },
    lines: [`Inspections: ${week.length} this week (${failedWeek.length} with failures), ${openFails.length} still failing`] };
}

// ---------------- Quantity ----------------
// Groups checklist items into a few categories for the report, by keywords in the description (first match wins; anything else is "Other"),
// so it works for any project or model without per-item configuration.
const QUANTITY_CATEGORIES = {
  'Rough-In': [['Circuits and wiring', /^\s*CKT\b|HOME ?RUN|CIRCUIT|\bWIRE\b/i], ['Site lighting', /SITE LIGHT|SIGN LIGHT|BOLLARD|\bPOLE\b/i], ['Panels and load centers', /LOAD ?CENTER|PANEL|\bMLO\b|BREAKER|DISCONNECT/i], ['Devices and cover plates', /PLATE|COVER|RECEPTACLE|SWITCH|\bDEVICE/i], ['Boxes', /\bBOX|JUNCTION|PANCAKE|\bJ-?BOX/i]],
  'Trim-Out': [['Cover plates', /PLATE|COVER/i], ['Detectors', /DETECTOR|SMOKE|\bCO\b|CARBON/i], ['Receptacles', /RECEPTACLE|OUTLET/i], ['Switches', /SWITCH|DIMMER/i], ['Fixtures', /FIXTURE|\bTYPE\s+T|LIGHT|FAN|SCONCE/i]],
  'Lighting': [['Exit and emergency', /\bEXIT\b|EMERGENCY/i], ['Sensors and controls', /SENSOR|DIMMER|CONTROL|OCCUPANCY|SWITCH/i], ['Fans', /\bFAN\b|EXHAUST/i], ['Fixtures', /FIXTURE|LIGHT|SCONCE|CHANDELIER|PENDANT|\bTYPE\s+T|^\s*(CB|DEC|CS|CU|CUE)\b|WRAP|DISK/i]],
  'Fire Alarm': [['Devices', /STROBE|HORN|DETECTOR|SMOKE|PULL|SPEAKER|CHIME|ANNUNCIATOR|\bFACP\b|MODULE/i], ['Boxes', /\bBOX|JUNCTION|RING/i]],
  'Data': [['Outlets and plates', /PLATE|JACK|OUTLET|PORT|FACEPLATE|\bCAT\s?\d|DATA|COAX|TV/i], ['Boxes', /\bBOX|RING|JUNCTION/i]]
};
const quantityCategory = (system, desc) => { const hit = (QUANTITY_CATEGORIES[system] || []).find(([, re]) => re.test(String(desc))); return hit ? hit[0] : 'Other'; };

export async function quantityReport(ctx) {
  // Units get their takeoff from the model (quantity_templates) assigned to them (unit_type); a unit's own row only
  // overrides it when it holds a custom checklist, and a unit nobody has opened yet has no row for that system.
  let states;
  try { states = await restAll(`/rest/v1/quantity_unit_states?project_id=eq.${ctx.projectId}&select=unit_id,unit_type,system,checklist&order=unit_id`, 200); }
  catch (_) { states = await restAll(`/rest/v1/quantity_unit_states?project_id=eq.${ctx.projectId}&select=unit_id,unit_type,checklist&order=unit_id`, 200); }
  const templates = new Map((await rest(`/rest/v1/quantity_templates?project_id=eq.${ctx.projectId}&is_active=eq.true&select=unit_type,checklist,system_drawings`) || []).map(t => [String(t.unit_type || '').trim().toUpperCase(), t]));
  let marks; let hasSystem = true;
  try { marks = await restAll(`/rest/v1/quantity_installed_marks?project_id=eq.${ctx.projectId}&select=unit_id,item_index,system&order=id`, 1000); }
  catch (_) { hasSystem = false; marks = await restAll(`/rest/v1/quantity_installed_marks?project_id=eq.${ctx.projectId}&select=unit_id,item_index&order=id`, 1000); }
  const installedKey = new Map(); for (const m of marks) { const k = `${m.unit_id}|${hasSystem ? (m.system || 'Rough-In') : 'Rough-In'}|${m.item_index}`; installedKey.set(k, (installedKey.get(k) || 0) + 1); }
  const hasTakeoff = l => Array.isArray(l) && l.some(x => Number(x?.takeoff) > 0);
  const byUnit = new Map(); for (const st of states) (byUnit.get(st.unit_id) || byUnit.set(st.unit_id, []).get(st.unit_id)).push(st);
  const sys = new Map(); const perUnit = [];
  for (const [unitId, rows] of byUnit) {
    const tpl = templates.get(String(rows.find(r => r.unit_type)?.unit_type || '').trim().toUpperCase());
    for (const system of QUANTITY_SYSTEMS) {
      const own = rows.find(r => (r.system || 'Rough-In') === system);
      const model = tpl ? (system === 'Rough-In' ? tpl.checklist : tpl.system_drawings?.[system]?.checklist) : null;
      const list = hasTakeoff(own?.checklist) ? own.checklist : hasTakeoff(model) ? model : [];
      let take = 0, inst = 0;
      list.forEach((it, idx) => {
        const t = Number(it?.takeoff || 0); if (t <= 0) return;
        const i = Math.min(t, installedKey.get(`${unitId}|${system}|${idx}`) || 0);
        take += t; inst += i;
        const sy = sys.get(system) || sys.set(system, { take: 0, inst: 0, items: new Map() }).get(system);
        sy.take += t; sy.inst += i;
        const key = String(it.description || `Item ${idx + 1}`).trim();
        const row = sy.items.get(key) || sy.items.set(key, { take: 0, inst: 0 }).get(key); row.take += t; row.inst += i;
      });
      if (take > 0) perUnit.push({ unit: unitId, system, take, inst });
    }
  }
  const totalTake = [...sys.values()].reduce((s, x) => s + x.take, 0), totalInst = [...sys.values()].reduce((s, x) => s + x.inst, 0);
  const pct = (a, b) => (b ? Math.round(100 * a / b) : 0);
  const photos = ctx.g.photos.filter(p => QUANTITY_SYSTEMS.includes(p.system)).sort((a, b) => b.t - a.t).slice(0, ctx.maxPhotos);
  setPhotoPx(ctx.px); await prefetch(photos.map(p => p.img));
  const d = await createDoc({ title: 'Weekly Quantity Report', project: ctx.name, tz: ctx.tz, now: ctx.now, since: ctx.since });
  d.heading();
  d.kpis([[`${pct(totalInst, totalTake)}%`, 'Installed vs takeoff', C.BLUE], [totalInst, 'Items installed', C.GREEN], [Math.max(0, totalTake - totalInst), 'Items remaining', C.DARK], [photos.length, 'Progress photos this week', C.DARK]]);
  const sysNames = [...sys.keys()].sort((a, b) => (QUANTITY_SYSTEMS.indexOf(a) + 1 || 99) - (QUANTITY_SYSTEMS.indexOf(b) + 1 || 99));
  d.section('Installed vs takeoff by system');
  if (!sysNames.length) d.note('No takeoff quantities are loaded yet.'); else d.table([{ h: 'System', w: 4 }, { h: 'Takeoff', w: 1.2 }, { h: 'Installed', w: 1.2 }, { h: 'Remaining', w: 1.2 }, { h: '%', w: 1 }], sysNames.map(n => { const s = sys.get(n); return [label(n), String(s.take), String(s.inst), String(s.take - s.inst), `${pct(s.inst, s.take)}%`]; }));
  for (const n of sysNames) {
    const cats = new Map();
    for (const [k, v] of sys.get(n).items) { const c = quantityCategory(n, k); const r = cats.get(c) || cats.set(c, { take: 0, inst: 0 }).get(c); r.take += v.take; r.inst += v.inst; }
    const order = (QUANTITY_CATEGORIES[n] || []).map(x => x[0]).concat('Other');
    const rows = order.filter(c => cats.has(c)).map(c => [c, cats.get(c)]);
    const tot = rows.reduce((a, [, v]) => ({ take: a.take + v.take, inst: a.inst + v.inst }), { take: 0, inst: 0 });
    d.section(`${label(n)} · by category`);
    d.table([{ h: 'Category', w: 5 }, { h: 'Takeoff', w: 1.1 }, { h: 'Installed', w: 1.1 }, { h: 'Remaining', w: 1.1 }, { h: '%', w: 0.9 }],
      [...rows.map(([c, v]) => [c, String(v.take), String(v.inst), String(v.take - v.inst), `${pct(v.inst, v.take)}%`]), ['Total', String(tot.take), String(tot.inst), String(tot.take - tot.inst), `${pct(tot.inst, tot.take)}%`]]);
  }
  d.section('Units with the most items remaining');
  const rem = new Map(); perUnit.forEach(u => rem.set(u.unit, (rem.get(u.unit) || 0) + (u.take - u.inst)));
  const top = [...rem.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 25);
  if (!top.length) d.note('Nothing remaining.'); else d.table([{ h: 'Unit', w: 1 }, { h: 'Location', w: 3 }, { h: 'Items remaining', w: 1.5 }], top.map(([id, v]) => [unitCell(ctx, id, 'overview'), unitWhere(ctx, id), String(v)]));
  if (photos.length) { d.newPage(); d.section('Progress photos this week'); await d.photos(photos.map(p => ({ img: p.img, cap1: `Unit ${p.unit} · ${label(p.system)}`, cap2: `${fmtDate(p.t, ctx.tz)}${p.by ? ' · ' + p.by : ''}` }))); }
  const bytes = await d.finish();
  return { key: 'quantity', filename: fname(ctx.name, 'Quantity', ctx.now), bytes, vars: { qty_pct: pct(totalInst, totalTake), qty_installed: totalInst, qty_remaining: Math.max(0, totalTake - totalInst) },
    lines: [`Quantity: ${pct(totalInst, totalTake)}% installed vs takeoff (${Math.max(0, totalTake - totalInst)} items remaining)`] };
}

// ---------------- Official Final ----------------
export async function finalReport(ctx) {
  const tasks = await rest(`/rest/v1/inspection_required_tasks?project_id=eq.${ctx.projectId}&kind=eq.official_ready&resolved_at=is.null&select=apt,payload,completed_at`) || [];
  const recs = await restAll(`/rest/v1/official_final_records?project_id=eq.${ctx.projectId}&select=unit_id,unit_number,building,floor,draft,current,updated_at&order=unit_number`);
  const result = r => String(r.current?.result || (r.draft ? 'Draft' : 'Not Scheduled'));
  const passed = recs.filter(r => /pass/i.test(result(r))), failedR = recs.filter(r => /fail/i.test(result(r)));
  const scheduled = recs.filter(r => !/pass|fail|not scheduled|draft/i.test(result(r)));
  const totalUnits = ctx.unitInfo.size;
  const d = await createDoc({ title: 'Weekly Official Final Report', project: ctx.name, tz: ctx.tz, now: ctx.now, since: ctx.since });
  d.heading();
  d.kpis([[tasks.length, 'Ready for final inspection', C.BLUE], [passed.length, 'Official Final passed', C.GREEN], [failedR.length, 'Official Final failed', C.RED], [Math.max(0, totalUnits - passed.length), 'Units without a pass', C.DARK]]);
  d.section('Units ready for final inspection');
  if (!tasks.length) d.note('No units are waiting for the final inspection.'); else d.table([{ h: 'Unit', w: 1 }, { h: 'Building', w: 3 }, { h: 'Ready since', w: 1.6 }], tasks.map(t => [{ t: String(t.apt), url: appLink(ctx.projectId, { go: 'official', apt: String(t.apt), b: t.payload?.building || '' }) }, t.payload?.building || '', t.completed_at ? fmtDate(t.completed_at, ctx.tz) : '']));
  d.section('Official Final results');
  if (!recs.length) d.note('No Official Final results have been recorded yet.');
  else d.table([{ h: 'Unit', w: 1 }, { h: 'Location', w: 2.6 }, { h: 'Result', w: 1.6, bold: true, color: r => (/pass/i.test(T(r[2])) ? C.GREEN : /fail/i.test(T(r[2])) ? C.RED : C.GRAY) }, { h: 'Date', w: 1.5 }, { h: 'Inspector', w: 2 }],
    recs.slice().sort((a, b) => Number(/fail/i.test(result(b))) - Number(/fail/i.test(result(a))) || String(a.unit_number).localeCompare(String(b.unit_number), undefined, { numeric: true })).map(r => { const url = appLink(ctx.projectId, { go: 'official', apt: String(r.unit_number), b: r.building || '' }); return [{ t: String(r.unit_number), url }, [r.building, r.floor].filter(Boolean).join(' · '), { t: result(r), url, color: /pass/i.test(result(r)) ? C.GREEN : /fail/i.test(result(r)) ? C.RED : C.GRAY }, r.current?.date ? fmtDate(r.current.date, ctx.tz) : '', r.current?.inspector || '']; }));
  const bytes = await d.finish();
  return { key: 'final', filename: fname(ctx.name, 'Official_Final', ctx.now), bytes, vars: { final_ready: tasks.length, final_passed: passed.length, final_failed: failedR.length },
    lines: [`Official Final: ${tasks.length} units ready for inspection, ${passed.length} passed, ${failedR.length} failed`] };
}
