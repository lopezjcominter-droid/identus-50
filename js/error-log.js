// Sends the errors the app hits on users' devices to the server (client-log function), so they can be seen in
// System health. Only for signed-in users; deduplicated; at most 15 per visit. Nothing is shown to the user.
(function () {
  'use strict';
  const seen = new Set(); let sent = 0;
  const NOISE = /ResizeObserver loop|^Script error\.?$|AbortError|The user aborted|Non-Error promise rejection|chrome-extension:|safari-extension:/i;
  const client = () => { try { return typeof sbClient !== 'undefined' ? sbClient : null; } catch (_) { return null; } };
  async function report(kind, message, stack) {
    try {
      message = String(message || '').slice(0, 600); if (!message || NOISE.test(message)) return;
      const key = kind + '|' + message.replace(/\d+/g, '#'); if (seen.has(key) || sent >= 15) return; seen.add(key);
      const sb = client(); if (!sb || !sb.auth) return;
      const { data } = await sb.auth.getSession(); const token = data && data.session && data.session.access_token; if (!token) return;
      sent++;
      fetch('/.netlify/functions/client-log', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ kind, message, stack: String(stack || '').slice(0, 2000), url: location.pathname + location.search.replace(/(token|key)=[^&]+/gi, '$1=…'), version: window.__APP_VERSION || '', online: navigator.onLine, projectId: typeof PROJECT_ID !== 'undefined' ? PROJECT_ID : null }) }).catch(() => {});
    } catch (_) {}
  }
  window.logClientError = (kind, message, stack) => report(kind || 'manual', message, stack);
  window.addEventListener('error', e => { if (e && e.message) report('error', e.message + (e.filename ? ' @' + String(e.filename).split('/').pop() + ':' + e.lineno : ''), e.error && e.error.stack); });
  window.addEventListener('unhandledrejection', e => { const r = e && e.reason; report('promise', (r && (r.message || r.error_description)) || String(r), r && r.stack); });
  // Failures the user sees as a red toast are the useful ones: log them too.
  window.addEventListener('load', () => setTimeout(() => {
    try {
      const orig = window.toast;
      if (typeof orig !== 'function' || orig.__logged) return;
      const wrapped = function (msg) { try { if (/^\s*❌|could not|failed|error/i.test(String(msg))) report('toast', String(msg)); } catch (_) {} return orig.apply(this, arguments); };
      wrapped.__logged = true; window.toast = wrapped;
    } catch (_) {}
  }, 2000));
})();
