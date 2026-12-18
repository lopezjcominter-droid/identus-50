// Scheduled: weekly Progress Report per project (its own day/time).
import { runScheduledProgress } from './progressreport/core.mjs';
export default async () => { const r = await runScheduledProgress(new Date()); console.log('weekly progress report', JSON.stringify(r)); return new Response('ok'); };
export const config = { schedule: '*/5 * * * *' };
