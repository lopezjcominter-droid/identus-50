// Installed app only: remember the tab (and, in Quantity Control, building and floor) per project,
// and go back to it when the app is opened again.
(function () {
  'use strict';
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  try { if (localStorage.getItem('pwa_force') === '1') standalone = true; } catch (e) {}
  if (!standalone) return;
  var pid = new URLSearchParams(location.search).get('project');
  if (!pid) return;
  var KEY = 'pwa_view_' + pid, restoring = true;
  var load = function () { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { return {}; } };
  var save = function (p) { if (restoring) return; try { localStorage.setItem(KEY, JSON.stringify(Object.assign(load(), p))); } catch (e) {} };

  var wrapTabs = function () {
    if (typeof window.switchMainTab !== 'function' || window.switchMainTab.__rv) return;
    var orig = window.switchMainTab;
    var wrapped = function (tab) { var r = orig.apply(this, arguments); save({ tab: tab }); return r; };
    wrapped.__rv = true; window.switchMainTab = wrapped;
  };
  wrapTabs();
  document.addEventListener('change', function (e) {
    var id = e.target && e.target.id;
    if (id === 'quantityBuildingSelect') save({ building: e.target.value, floor: '' });
    else if (id === 'quantityFloorSelect') save({ floor: e.target.value });
  }, true);

  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var waitFor = async function (fn, ms) { var t = Date.now(); while (Date.now() - t < ms) { try { var v = fn(); if (v) return v; } catch (e) {} await sleep(300); } return null; };
  var setSelect = function (sel, value) {
    if (!sel || !value) return false;
    var opt = Array.prototype.find.call(sel.options, function (o) { return o.value === value; });
    if (!opt) return false;
    sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); return true;
  };

  (async function restore() {
    var saved = load();
    try {
      if (saved.tab && saved.tab !== 'dashboard') {
        var btn = await waitFor(function () {
          if (document.documentElement.classList.contains('proj-loading') || typeof window.switchMainTab !== 'function') return null;
          var b = Array.prototype.find.call(document.querySelectorAll('button.tab-main'), function (x) { return (x.getAttribute('onclick') || '').indexOf("'" + saved.tab + "'") >= 0; });
          return b && b.offsetParent ? b : null;
        }, 40000);
        if (btn) {
          await sleep(800); wrapTabs(); window.switchMainTab(saved.tab, btn);
          if (saved.tab === 'quantity' && (saved.floor || saved.building)) {
            var fsel = await waitFor(function () { var s = document.getElementById('quantityFloorSelect'); return s && s.options.length > 1 ? s : null; }, 20000);
            if (fsel) {
              if (saved.building) { setSelect(document.getElementById('quantityBuildingSelect'), saved.building); await sleep(600); }
              if (saved.floor) setSelect(document.getElementById('quantityFloorSelect'), saved.floor);
            }
          }
        }
      }
    } catch (e) {}
    restoring = false;
  })();
})();
