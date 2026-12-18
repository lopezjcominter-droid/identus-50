// Chooses and runs the extra reports of the weekly e-mail (settings.include = { progress, punch, inspections, quantity, final }).
import { punchReport, inspectionsReport, quantityReport, finalReport } from './reports.mjs';
export const INCLUDE_KEYS = ['progress', 'punch', 'inspections', 'quantity', 'final'];
const BUILDERS = { punch: punchReport, inspections: inspectionsReport, quantity: quantityReport, final: finalReport };
export const included = settings => { const inc = settings?.include && typeof settings.include === 'object' ? settings.include : {}; return Object.fromEntries(INCLUDE_KEYS.map(k => [k, inc[k] !== false])); };
// Runs the selected extra builders; one failing report never blocks the e-mail.
export async function runExtras(settings, ctx, only) {
  const inc = included(settings); const out = [];
  for (const k of Object.keys(BUILDERS)) {
    if (only ? only !== k : !inc[k]) continue;
    try { out.push(await BUILDERS[k](ctx)); } catch (e) { console.error('weekly report failed', k, e.message); out.push({ key: k, error: e.message, vars: {}, lines: [] }); }
  }
  return out;
}
