// Links from the weekly report PDFs: ?project=…&go=unit|punch|official|quantity&apt=…&b=…&f=…&tab=…&id=…
// After sign-in and data load, opens the unit (on a given tab), the Punch List item, or the main tab.
(() => {
  let q; try { q = new URLSearchParams(location.search); } catch (_) { return; }
  const go = q.get('go'); if (!go) return;
  const p = { apt: q.get('apt') || '', b: q.get('b') || '', f: q.get('f') || '', tab: q.get('tab') || 'overview', id: q.get('id') || '' };
  const tabBtn = name => [...document.querySelectorAll('.tab-main')].find(b => (b.getAttribute('onclick') || '').includes(`'${name}'`));
  const ready = () => {
    try {
      const signed = typeof sbClient !== 'undefined' && sbClient;
      return !!(signed && Array.isArray(data) && data.length && typeof switchMainTab === 'function' && document.getElementById('appContent') && document.getElementById('appContent').style.display !== 'none');
    } catch (_) { return false; }
  };
  const clean = () => { try { const u = new URL(location.href); ['go', 'apt', 'b', 'f', 'tab', 'id'].forEach(k => u.searchParams.delete(k)); history.replaceState(null, '', u.pathname + (u.search || '') + u.hash); } catch (_) {} };
  const run = async () => {
    clean();
    if (go === 'unit') {
      const norm = v => String(v || '').trim().toLowerCase();
      const unit = data.find(u => norm(u.apt) === norm(p.apt) && (!p.b || norm(u.building) === norm(p.b)) && (!p.f || norm(u.floor) === norm(p.f))) || data.find(u => norm(u.apt) === norm(p.apt));
      if (!unit) { if (typeof toast === 'function') toast('Unit not found'); return; }
      await openDetailsModal(unit.apt, unit.building, unit.floor, { stopPropagation() {} });
      if (p.tab && p.tab !== 'overview') setTimeout(() => { try { switchDetailsTab(p.tab); } catch (_) {} }, 400);
    } else if (go === 'punch') {
      switchMainTab('punch', tabBtn('punch'));
      const find = () => (typeof punchlist !== 'undefined' ? punchlist.findIndex(i => String(i.id) === p.id) : -1);
      let idx = -1;
      for (let k = 0; k < 12 && idx < 0; k++) { await new Promise(r => setTimeout(r, 700)); idx = find(); } // the list loads after the tab opens
      for (let k = 0; k < 8 && idx < 0 && typeof loadMorePunchlist === 'function'; k++) { try { await loadMorePunchlist(); } catch (_) { break; } idx = find(); } // older items
      if (idx >= 0) viewEvent(idx);
      else if (typeof toast === 'function') toast('Punch List item not found (it may have been deleted)');
    } else if (go === 'official' || go === 'quantity') {
      switchMainTab(go, tabBtn(go));
    }
  };
  let tries = 0;
  const tick = () => { if (ready()) { setTimeout(run, 600); return; } if (++tries < 240) setTimeout(tick, 1000); };
  setTimeout(tick, 1000);
})();
