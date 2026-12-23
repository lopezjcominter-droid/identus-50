// Asks the server to e-mail an immediate alert (inspection failed / new punch item). Fire and forget: a failed
// alert never affects saving. The server reads the record itself and decides who receives it.
(function () {
  'use strict';
  window.notifyEvent = async function (kind, id) {
    try {
      if (!navigator.onLine || typeof sbClient === 'undefined' || !sbClient || typeof PROJECT_ID === 'undefined' || !id) return;
      const { data } = await sbClient.auth.getSession(); const token = data && data.session && data.session.access_token; if (!token) return;
      fetch('/.netlify/functions/notify-event', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ kind, id, projectId: PROJECT_ID }) }).catch(() => {});
    } catch (_) {}
  };
})();
