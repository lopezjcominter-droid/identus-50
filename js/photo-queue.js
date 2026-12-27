// Photo queue: photos are saved on the device first and uploaded in the
// background, one at a time, with automatic retries. The record that holds the
// photo gets its final Storage URL right away (the path is chosen up front), so
// saving an event / punch item / inspection never waits for the network and the
// photo is shown from the device until the upload finishes.
//
//   photoQueue.enqueue(path, blob, thumbBlob) -> true when it is stored on the device
//   photoQueue.cancel(paths)                  -> drop pending uploads (record deleted)
//   photoQueue.drain(true)                    -> upload now
(function () {
  'use strict';
  const DB_NAME = 'identus_photoq', STORE = 'items', BUCKET = 'identus-files';
  const RE = /\/storage\/v1\/object\/(?:public|sign|authenticated)\/identus-files\/([^?#]+)/;
  const UPLOAD_TIMEOUT = 60000, KEEP_AFTER_UPLOAD = 15 * 60 * 1000;
  const mem = new Map();          // path -> { blob, thumb, urls:{}, doneAt }
  let running = false, lastError = '', badge = null, panel = null, loaded = false, pendingNow = 0;

  const client = () => { try { return typeof sbClient !== 'undefined' ? sbClient : null; } catch (_) { return null; } };
  const idb = () => new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'path' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction(STORE, mode); const out = fn(t.objectStore(STORE)); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); };
  const allItems = async () => { try { return await tx('readonly', s => s.getAll()); } catch (_) { return []; } };
  const putItem = item => tx('readwrite', s => { s.put(item); });
  const delItem = path => tx('readwrite', s => { s.delete(path); }).catch(() => {});

  function remember(item) {
    if (!mem.has(item.path)) mem.set(item.path, { blob: item.blob, thumb: item.thumb, urls: {}, doneAt: 0 });
  }
  function objUrl(entry, kind) {
    const blob = kind === 'thumb' && entry.thumb ? entry.thumb : entry.blob;
    const k = blob === entry.blob ? 'full' : 'thumb';
    if (!entry.urls[k]) entry.urls[k] = URL.createObjectURL(blob);
    return entry.urls[k];
  }
  function forget(path) { const e = mem.get(path); if (!e) return; Object.values(e.urls).forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} }); mem.delete(path); }

  // ---------- status badge ----------
  async function pendingCount() { return (await allItems()).length; }
  function ensureUi() {
    if (badge) return;
    badge = document.createElement('button'); badge.type = 'button'; badge.id = 'photoQueueBadge'; badge.setAttribute('data-no-translate', '');
    badge.style.cssText = 'display:none;position:fixed;left:12px;bottom:12px;z-index:100001;border:0;border-radius:999px;padding:8px 14px;background:#1E40AF;color:#fff;font:600 13px/1.2 -apple-system,Segoe UI,Arial,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer;';
    badge.onclick = togglePanel;
    document.body.appendChild(badge);
  }
  async function refreshUi() {
    if (!document.body) return;
    ensureUi();
    const items = await allItems();
    if (!items.length) { pendingNow = 0; badge.style.display = 'none'; if (panel) panel.remove(), panel = null; return; }
    badge.style.display = 'block';
    const oldestAt = items.reduce((m, i) => Math.min(m, i.createdAt || Date.now()), Date.now());
    const stale = items.length >= 10 || (Date.now() - oldestAt) > 10 * 60000;
    pendingNow = items.length;
    badge.style.background = stale ? '#B91C1C' : (navigator.onLine ? '#1E40AF' : '#B45309');
    badge.textContent = `${stale ? '⚠️' : (navigator.onLine ? '📤' : '📴')} ${items.length} photo${items.length === 1 ? '' : 's'} pending${stale ? ' - keep the app open' : ''}`;
    if (panel) fillPanel(items);
  }
  function fillPanel(items) {
    const oldest = items.reduce((m, i) => Math.min(m, i.createdAt || Date.now()), Date.now());
    const mins = Math.max(0, Math.round((Date.now() - oldest) / 60000));
    panel.innerHTML = `<div style="font-weight:700;margin-bottom:6px;">${items.length} photo${items.length === 1 ? '' : 's'} saved on this device</div>
      <div style="color:#475569;margin-bottom:8px;">${navigator.onLine ? 'Uploading in the background. Keep the app open until they finish.' : 'Offline: they will upload when the connection is back.'}${mins >= 1 ? ` Oldest: ${mins} min ago.` : ''}${lastError ? `<br><span style="color:#B91C1C;">Last error: ${lastError}</span>` : ''}</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;"><button type="button" data-a="close" style="padding:7px 12px;border:1px solid #CBD5E1;background:#fff;border-radius:7px;cursor:pointer;">Close</button><button type="button" data-a="now" style="padding:7px 12px;border:0;background:#1E40AF;color:#fff;border-radius:7px;font-weight:600;cursor:pointer;">Upload now</button></div>`;
    panel.querySelector('[data-a=close]').onclick = () => { panel.remove(); panel = null; };
    panel.querySelector('[data-a=now]').onclick = () => { drain(true); };
  }
  async function togglePanel() {
    if (panel) { panel.remove(); panel = null; return; }
    panel = document.createElement('div'); panel.setAttribute('data-no-translate', '');
    panel.style.cssText = 'position:fixed;left:12px;bottom:56px;z-index:100001;width:min(320px,calc(100vw - 24px));background:#fff;border:1px solid #CBD5E1;border-radius:12px;padding:14px;font:13px/1.4 -apple-system,Segoe UI,Arial,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.25);color:#0F172A;';
    document.body.appendChild(panel); fillPanel(await allItems());
  }
  const toast = msg => { try { (window.appToast || window.toast || (() => {}))(msg); } catch (_) {} };

  // ---------- upload worker ----------
  async function uploadOne(item, sb) {
    const upload = sb.storage.from(BUCKET).upload(item.path, item.blob, { contentType: 'image/jpeg', upsert: true });
    const result = await Promise.race([upload, new Promise((_, rej) => setTimeout(() => rej(new Error('upload timeout')), UPLOAD_TIMEOUT))]);
    if (result && result.error) throw result.error;
    if (item.thumb) { try { await sb.storage.from(BUCKET).upload(item.path.replace(/\.jpe?g$/i, '_t.jpg'), item.thumb, { contentType: 'image/jpeg', upsert: true }); } catch (_) {} }
  }
  async function drain(force) {
    if (running) return;
    const sb = client();
    if (!sb || !sb.storage || !navigator.onLine) { refreshUi(); return; }
    running = true; let sent = 0, failed = 0;
    try {
      const items = (await allItems()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      for (const item of items) {
        if (!navigator.onLine) break;
        if (!force && item.nextAt && item.nextAt > Date.now()) continue;
        try {
          await uploadOne(item, sb);
          await delItem(item.path);
          const e = mem.get(item.path); if (e) e.doneAt = Date.now();
          try { window.sbSignForget && window.sbSignForget(item.path); } catch (_) {}
          sent++; lastError = '';
        } catch (err) {
          failed++; lastError = String((err && err.message) || err || 'upload failed').slice(0, 120);
          item.tries = (item.tries || 0) + 1;
          item.nextAt = Date.now() + Math.min(300000, 5000 * Math.pow(2, Math.min(item.tries, 6)));
          try { await putItem(item); } catch (_) {}
        }
        refreshUi();
      }
    } finally { running = false; }
    refreshUi();
    if (sent && !failed && !(await pendingCount())) toast(`✅ ${sent} photo${sent === 1 ? '' : 's'} uploaded`);
    // free the local copies that are no longer needed (kept briefly so a cached "not found" signature still shows them)
    mem.forEach((e, p) => { if (e.doneAt && Date.now() - e.doneAt > KEEP_AFTER_UPLOAD) forget(p); });
  }

  // ---------- public API ----------
  async function enqueue(path, blob, thumb) {
    try {
      const item = { path, blob, thumb: thumb || null, createdAt: Date.now(), tries: 0, nextAt: 0 };
      await putItem(item); remember(item);
      try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (_) {}
      refreshUi(); setTimeout(() => drain(), 50);
      return true;
    } catch (e) { console.warn('photo queue unavailable, uploading directly', e); return false; }
  }
  async function cancel(paths) {
    for (const p of (paths || [])) { const full = String(p).replace(/_t\.jpg$/i, '.jpg'); await delItem(full); forget(full); }
    refreshUi();
  }

  // A pending photo is not in Storage yet: show it from the device.
  document.addEventListener('error', e => {
    const img = e.target; if (!(img instanceof HTMLImageElement)) return;
    const src = img.currentSrc || img.src || ''; const m = src.match(RE); if (!m) return;
    let path; try { path = decodeURIComponent(m[1]); } catch (_) { return; }
    const thumb = /_t\.jpg$/i.test(path); const entry = mem.get(thumb ? path.replace(/_t\.jpg$/i, '.jpg') : path);
    if (!entry) return;
    const url = objUrl(entry, thumb ? 'thumb' : 'full');
    if (img.dataset.pqShown === url) return; // the local copy itself failed: let the page's own fallback run
    img.dataset.pqShown = url; e.stopImmediatePropagation(); img.src = url;
  }, true);

  async function init() {
    if (loaded) return; loaded = true;
    (await allItems()).forEach(remember);
    refreshUi(); setTimeout(() => drain(), 3000);
  }
  // Closing the app with photos still pending: warn, and ask the browser not to evict the stored photos.
  window.addEventListener('beforeunload', e => { if (pendingNow > 0) { e.preventDefault(); e.returnValue = ''; } });
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (_) {}
  window.addEventListener('online', () => { refreshUi(); setTimeout(() => drain(true), 1000); });
  window.addEventListener('offline', refreshUi);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) drain(); });
  setInterval(() => { drain(); }, 20000);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  window.photoQueue = { enqueue, cancel, drain, pendingCount };
})();
