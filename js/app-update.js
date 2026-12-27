// "A new version is available": installed iPad apps keep an old copy for a long time. The build writes
// version.json; this banner appears when the live version differs from the one this page started with.
(function () {
  'use strict';
  let current = null, shown = false;
  async function live() {
    try { const r = await fetch('/version.json?t=' + Date.now(), { cache: 'no-store' }); if (!r.ok) return null; const j = await r.json(); return j && j.v ? String(j.v) : null; } catch (_) { return null; }
  }
  function banner() {
    if (shown || !document.body) return; shown = true;
    const b = document.createElement('div'); b.setAttribute('data-no-translate', '');
    b.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:14px;z-index:100003;display:flex;gap:10px;align-items:center;background:#0F172A;color:#fff;padding:10px 14px;border-radius:12px;font:600 14px/1.2 -apple-system,Segoe UI,Arial,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);max-width:calc(100vw - 24px);';
    b.innerHTML = '<span>🔄 A new version is available</span><button type="button" data-u style="border:0;border-radius:8px;background:#fff;color:#0F172A;font-weight:700;padding:7px 12px;cursor:pointer;">Update</button><button type="button" data-x aria-label="Later" style="border:0;background:none;color:#94A3B8;font-size:18px;cursor:pointer;">×</button>';
    b.querySelector('[data-u]').onclick = async () => {
      try { const regs = await navigator.serviceWorker?.getRegistrations?.(); (regs || []).forEach(r => r.update && r.update()); } catch (_) {}
      location.reload();
    };
    b.querySelector('[data-x]').onclick = () => { b.remove(); setTimeout(() => { shown = false; }, 30 * 60 * 1000); };
    document.body.appendChild(b);
  }
  async function check() {
    const v = await live(); if (!v) return;
    window.__APP_VERSION = current || v;
    if (current === null) { current = v; window.__APP_VERSION = v; return; }
    if (v !== current) banner();
  }
  check();
  setInterval(check, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.addEventListener('online', check);
})();
