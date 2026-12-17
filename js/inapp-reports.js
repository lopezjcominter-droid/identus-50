// Installed app only: reports, print views and PDFs that the app builds in a blank window are shown
// inside the app (full-screen, with Back and Print) instead of opening a separate window.
// In a normal browser tab nothing changes.
(function () {
  'use strict';
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  try { if (localStorage.getItem('pwa_force') === '1') standalone = true; } catch (e) {}
  if (!standalone) return;
  var origOpen = window.open.bind(window);
  var overlay = null, frame = null, titleEl = null;

  function closeOverlay(fromPop) {
    if (!overlay) return;
    overlay.remove(); overlay = null; frame = null;
    document.documentElement.style.overflow = '';
    if (!fromPop && history.state && history.state.inappReport) { try { history.back(); } catch (e) {} }
  }
  window.addEventListener('popstate', function () { if (overlay) closeOverlay(true); });

  function ensureOverlay() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.id = 'inappReportOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#fff;display:flex;flex-direction:column;padding-top:env(safe-area-inset-top)';
    overlay.innerHTML =
      '<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:#1E3A8A;color:#fff;flex:none">' +
      '<button type="button" data-a="back" style="padding:8px 14px;border:0;border-radius:6px;background:#fff;color:#1E3A8A;font-weight:600;font-size:14px;cursor:pointer">\u2190 Back</button>' +
      '<span data-a="title" style="flex:1;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></span>' +
      '<button type="button" data-a="print" style="padding:8px 14px;border:0;border-radius:6px;background:#fff;color:#1E3A8A;font-weight:600;font-size:14px;cursor:pointer">Print / PDF</button></div>' +
      '<iframe style="flex:1;border:0;width:100%;background:#fff"></iframe>';
    frame = overlay.querySelector('iframe'); titleEl = overlay.querySelector('[data-a=title]');
    overlay.querySelector('[data-a=back]').onclick = function () { closeOverlay(false); };
    overlay.querySelector('[data-a=print]').onclick = function () { try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (e) {} };
    document.body.appendChild(overlay);
    document.documentElement.style.overflow = 'hidden';
    try { history.pushState({ inappReport: 1 }, ''); } catch (e) {}
  }

  function makeWindow() {
    var buf = '', loaded = false, loadCbs = [], win;
    var render = function () {
      ensureOverlay(); loaded = false;
      var m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(buf);
      titleEl.textContent = m ? m[1].replace(/<[^>]*>/g, '') : 'Report';
      var f = frame;
      f.onload = function () { loaded = true; var cbs = loadCbs.slice(); loadCbs = []; cbs.forEach(function (cb) { try { cb.call(win); } catch (e) {} }); };
      f.srcdoc = buf;
    };
    var doc = {
      open: function () { buf = ''; return doc; },
      write: function () { buf += Array.prototype.join.call(arguments, ''); },
      writeln: function () { buf += Array.prototype.join.call(arguments, '') + '\n'; },
      close: function () { render(); },
      querySelectorAll: function (s) { try { return frame && frame.contentDocument ? frame.contentDocument.querySelectorAll(s) : []; } catch (e) { return []; } },
      querySelector: function (s) { try { return frame && frame.contentDocument ? frame.contentDocument.querySelector(s) : null; } catch (e) { return null; } },
      getElementById: function (s) { try { return frame && frame.contentDocument ? frame.contentDocument.getElementById(s) : null; } catch (e) { return null; } },
      get readyState() { return loaded ? 'complete' : 'loading'; },
      get body() { try { return frame && frame.contentDocument ? frame.contentDocument.body : null; } catch (e) { return null; } },
      get title() { return titleEl ? titleEl.textContent : ''; },
      set title(v) { if (titleEl) titleEl.textContent = v; }
    };
    win = {
      document: doc,
      get closed() { return !overlay; },
      focus: function () {},
      blur: function () {},
      close: function () { closeOverlay(false); },
      print: function () {
        var go = function () { try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (e) {} };
        if (loaded) go(); else loadCbs.push(go);
      },
      addEventListener: function (t, cb) { if (t === 'load') { if (loaded) setTimeout(cb, 0); else loadCbs.push(cb); } },
      set onload(cb) { if (loaded) setTimeout(cb, 0); else loadCbs.push(cb); },
      location: { set href(v) { try { origOpen(v, '_blank'); } catch (e) {} } }
    };
    return win;
  }

  window.open = function (url) {
    if (url === '' || url == null || url === 'about:blank') return makeWindow();
    return origOpen.apply(window, arguments);
  };
})();
