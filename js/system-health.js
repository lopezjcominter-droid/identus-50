// "🩺 System health" (admins): storage used and the errors the app reported in the last 7 days.
(function () {
  'use strict';
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const client = () => { try { return typeof sbClient !== 'undefined' ? sbClient : null; } catch (_) { return null; } };
  const isAdmin = () => window.userRole === 'admin';
  const gb = n => (Number(n) / 1024 ** 3);
  const fmt = n => gb(n) >= 1 ? gb(n).toFixed(2) + ' GB' : (Number(n) / 1048576).toFixed(0) + ' MB';
  const ago = iso => { const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000); return m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };

  function ensureButton() {
    let b = document.getElementById('systemHealthBtn');
    if (!b) {
      const anchor = document.getElementById('progressReportBtn'); if (!anchor || !anchor.parentNode) return;
      b = document.createElement('button'); b.type = 'button'; b.id = 'systemHealthBtn'; b.className = anchor.className; b.title = 'Storage used and errors reported by the app (admins)';
      b.textContent = '🩺 System health'; b.onclick = open; anchor.parentNode.insertBefore(b, anchor.nextSibling);
    }
    b.style.display = isAdmin() ? '' : 'none';
  }
  setInterval(ensureButton, 1500); window.addEventListener('DOMContentLoaded', ensureButton);

  async function open() {
    if (!isAdmin()) return;
    const ov = document.createElement('div'); ov.setAttribute('data-no-translate', '');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:100004;display:flex;align-items:center;justify-content:center;padding:16px;';
    ov.innerHTML = '<div style="background:#fff;border-radius:14px;width:min(760px,100%);max-height:90vh;overflow:auto;padding:18px;font:14px/1.45 -apple-system,Segoe UI,Arial,sans-serif;color:#0F172A;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;"><h3 style="margin:0;">🩺 System health</h3><button type="button" data-x style="border:0;background:none;font-size:22px;cursor:pointer;">×</button></div><div data-body>Loading…</div></div>';
    ov.onclick = e => { if (e.target === ov || e.target.hasAttribute('data-x')) ov.remove(); };
    document.body.appendChild(ov);
    const body = ov.querySelector('[data-body]');
    try {
      const { data } = await client().auth.getSession();
      const r = await fetch('/.netlify/functions/system-health', { headers: { Authorization: 'Bearer ' + data.session.access_token } });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
      let html = '<h4 style="margin:6px 0;">Storage</h4>';
      if (j.storage.missing) html += '<p style="color:#B45309;">Not available yet: run the <code>storage_usage()</code> SQL (supabase/migrations/20261223_client_errors_storage_usage.sql).</p>';
      else {
        const lim = j.storage.limitBytes; const pct = lim ? Math.min(100, j.storage.totalBytes / lim * 100) : null;
        html += `<p style="margin:4px 0;"><b>${fmt(j.storage.totalBytes)}</b> used${lim ? ` of ${fmt(lim)} (${pct.toFixed(0)}%)` : ' · set STORAGE_LIMIT_GB in Netlify to see the limit and get alerts'}</p>`;
        if (lim) html += `<div style="height:10px;background:#E2E8F0;border-radius:6px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:${pct >= 80 ? '#DC2626' : pct >= 60 ? '#F59E0B' : '#16A34A'};"></div></div>`;
        html += '<table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:13px;"><tr style="text-align:left;color:#475569;"><th>Bucket</th><th>Files</th><th>Size</th><th>Added last 7 days</th></tr>' + j.storage.buckets.sort((a, b) => b.bytes - a.bytes).map(b => `<tr style="border-top:1px solid #E2E8F0;"><td>${esc(b.bucket_id)}</td><td>${b.objects}</td><td>${fmt(b.bytes)}</td><td>${fmt(b.bytes_7d)}</td></tr>`).join('') + '</table>';
      }
      html += '<h4 style="margin:16px 0 6px;">Errors reported by the app</h4>';
      if (j.errors.missing) html += '<p style="color:#B45309;">Not available yet: run the <code>client_errors</code> SQL (same migration file).</p>';
      else {
        html += `<p style="margin:4px 0;">${j.errors.last24h} in the last 24 hours · ${j.errors.last7d} in the last 7 days</p>`;
        html += j.errors.groups.length ? '<table style="width:100%;border-collapse:collapse;font-size:13px;"><tr style="text-align:left;color:#475569;"><th>Problem</th><th>Times</th><th>Last</th><th>Who</th></tr>' + j.errors.groups.map(g => `<tr style="border-top:1px solid #E2E8F0;vertical-align:top;"><td>${esc(g.message.slice(0, 160))}<div style="color:#94A3B8;font-size:11px;">${esc(g.kind)}${g.version ? ' · v ' + esc(String(g.version).slice(0, 12)) : ''}</div></td><td>${g.count}</td><td>${ago(g.lastSeen)}</td><td>${esc(g.users.join(', '))}</td></tr>`).join('') + '</table>' : '<p style="color:#16A34A;">No errors reported. 👍</p>';
      }
      body.innerHTML = html;
    } catch (e) { body.innerHTML = `<p style="color:#B91C1C;">Could not load: ${esc(e.message || e)}</p>`; }
  }
  window.openSystemHealth = open;
})();
