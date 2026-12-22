/* Identus 50 · AI Knowledge Base — stage 1 (upload, registry, processing queue).
 * Kept in its own file so it cannot break Quantity Control or other modules.
 * Uses the app's existing globals: sbClient, PROJECT_ID, userRole,
 * quantityEnsurePdfJs, officialFinalEscape. No AI calls yet. */
(function () {
  'use strict';
  const BUCKET = 'ai-docs';
  const CATEGORIES = [
    { id: 'drawings', label: 'Drawings' },
    { id: 'specifications', label: 'Specifications' },
    { id: 'rfi', label: 'RFI' },
    { id: 'other', label: 'Other Documents' }
  ];
  const STATUS = {
    pending: ['Queued', '#92400E', '#FFFBEB', '#FCD34D'],
    processing: ['Processing', '#1D4ED8', '#EFF6FF', '#93C5FD'],
    ready: ['Ready', '#166534', '#F0FDF4', '#86EFAC'],
    needs_review: ['Needs review', '#9A3412', '#FFF7ED', '#FDBA74'],
    error: ['Error', '#B91C1C', '#FEF2F2', '#FCA5A5']
  };
  let activeCategory = 'drawings';
  let documents = [];
  let tableMissing = false;
  let pageStats = {}; let relations = []; let editingId = null; let pollTimer = null;
  const esc = v => (typeof officialFinalEscape === 'function' ? officialFinalEscape(String(v ?? '')) : String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const canManage = () => window.userRole === 'admin' || window.userRole === 'pm';
  // Inspectors can ask the assistant; only Admin/PM manage the Knowledge Base.
  const canChat = () => canManage() || window.userRole === 'inspector';
  const client = () => (typeof sbClient !== 'undefined' ? sbClient : null);
  const projectId = () => (typeof PROJECT_ID !== 'undefined' ? PROJECT_ID : null);

  async function sha256(buffer) {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  async function pageCount(buffer) {
    try {
      const pdfjs = await quantityEnsurePdfJs();
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(buffer.slice(0)) }).promise;
      const n = pdf.numPages; try { pdf.destroy(); } catch (_) {}
      return n;
    } catch (_) { return null; }
  }
  // Render each PDF page to JPEGs (whole sheet + 4 zoomed quarters) so the AI
  // can read drawings, which are vector art with no text layer.
  async function renderPageImages(pdf, pageNumber, pid, docId) {
    const page = await pdf.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(3200 / base.width, Math.sqrt(14_000_000 / (base.width * base.height)));
    const viewport = page.getViewport({ scale });
    const full = document.createElement('canvas'); full.width = Math.ceil(viewport.width); full.height = Math.ceil(viewport.height);
    const ctx = full.getContext('2d', { alpha: false }); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, full.width, full.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const crop = (sx, sy, sw, sh, maxW) => { const c = document.createElement('canvas'); const k = Math.min(1, maxW / sw); c.width = Math.round(sw * k); c.height = Math.round(sh * k); c.getContext('2d').drawImage(full, sx, sy, sw, sh, 0, 0, c.width, c.height); return c; };
    const W = full.width, H = full.height, hw = Math.ceil(W / 2), hh = Math.ceil(H / 2);
    const parts = [crop(0, 0, W, H, 1600), crop(0, 0, hw, hh, 1600), crop(W - hw, 0, hw, hh, 1600), crop(0, H - hh, hw, hh, 1600), crop(W - hw, H - hh, hw, hh, 1600)];
    // The 5 images of a page upload at the same time (was one after another).
    const sb = client();
    const paths = await Promise.all(parts.map(async (part, i) => {
      const blob = await new Promise(resolve => part.toBlob(resolve, 'image/jpeg', 0.85));
      part.width = 0; part.height = 0;
      const path = `${pid}/pages/${docId}/p${pageNumber}-${i}.jpg`;
      const up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: true });
      if (up.error) throw up.error;
      return path;
    }));
    full.width = 0; full.height = 0; try { page.cleanup(); } catch (_) {}
    return paths;
  }
  async function openPdf(buffer) { const pdfjs = await quantityEnsurePdfJs(); return pdfjs.getDocument({ data: new Uint8Array(buffer.slice(0)) }).promise; }
  function safeName(name) { return String(name || 'document.pdf').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120); }

  async function load() {
    const sb = client(); const pid = projectId();
    if (!sb || !pid) return;
    const { data, error } = await sb.from('ai_documents').select('id,category,file_name,storage_path,page_count,status,error,sheet_number,title,discipline,building,floor,revision,metadata,metadata_confirmed,is_current_revision,size_bytes,created_at').eq('project_id', pid).order('created_at', { ascending: false });
    if (error) { tableMissing = /ai_documents|PGRST205|42P01|does not exist/i.test(error.message || '') ; documents = []; if (!tableMissing) console.warn('AI Knowledge Base load failed', error); return; }
    tableMissing = false; documents = data || [];
    const pages = await sb.from('ai_document_pages').select('document_id,status').eq('project_id', pid);
    pageStats = {}; (pages.data || []).forEach(p => { const s = pageStats[p.document_id] || (pageStats[p.document_id] = { total: 0, ready: 0, error: 0 }); s.total++; if (p.status === 'ready') s.ready++; if (p.status === 'error') s.error++; });
    const rel = await sb.from('ai_relations').select('id,from_document_id,to_document_id,to_sheet,relation,source,confirmed').eq('project_id', pid);
    relations = rel.data || [];
    schedulePoll();
  }

  function chip(status) {
    const [label, fg, bg, border] = STATUS[status] || STATUS.pending;
    return `<span style="font-size:10px;font-weight:600;padding:2px 8px;border-radius:999px;color:${fg};background:${bg};border:1px solid ${border};white-space:nowrap;">${label}</span>`;
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    const busy = documents.some(d => d.status === 'pending' || d.status === 'processing');
    if (busy && document.getElementById('aiKnowledgeBaseHost')?.offsetParent) pollTimer = setTimeout(() => refresh().catch(() => {}), 15000);
  }
  function metaLine(d) {
    const bits = [d.sheet_number && `<b>${esc(d.sheet_number)}</b>`, d.title && esc(d.title), d.discipline && esc(d.discipline), d.revision && `Rev ${esc(String(d.revision).replace(/^\s*rev(ision)?\.?\s*/i, ''))}`, d.building && esc(d.building), d.floor && esc(d.floor)].filter(Boolean);
    return bits.length ? `<div style="flex-basis:100%;font-size:11px;color:#334155;">${bits.join(' · ')}${d.metadata_confirmed ? ' <span style="color:#15803D;">✓ confirmed</span>' : (d.status === 'ready' || d.status === 'needs_review' ? ' <span style="color:#B45309;">· AI suggestion, not confirmed</span>' : '')}${d.is_current_revision ? ' <span style="color:#1D4ED8;font-weight:600;">· CURRENT REVISION</span>' : ''}</div>` : '';
  }
  function progress(d) {
    const s = pageStats[d.id]; if (!s || !s.total || d.status === 'ready') return '';
    return `<span style="color:#475569;font-size:11px;">${s.ready}/${s.total} pages read${s.error ? ` · ${s.error} failed` : ''}</span>`;
  }
  function editor(d) {
    if (editingId !== d.id) return '';
    const field = (key, label) => `<label style="display:flex;flex-direction:column;gap:2px;font-size:11px;color:#475569;">${label}<input id="aiKbEdit_${key}" value="${esc(d[key] || '')}" style="padding:5px 7px;border:1px solid #CBD5E1;border-radius:5px;font-size:12px;"></label>`;
    const rels = relations.filter(r => r.from_document_id === d.id);
    const docName = id => esc(documents.find(x => x.id === id)?.file_name || '');
    const relRows = rels.length ? rels.map(r => `<div style="display:flex;gap:6px;align-items:center;font-size:11px;"><span>${esc(r.relation)} <b>${esc(r.to_sheet || '')}</b>${r.to_document_id ? ` → ${docName(r.to_document_id)}` : ' <span style="color:#B45309;">(not uploaded)</span>'}</span>${r.confirmed ? '<span style="color:#15803D;">✓</span>' : `<button type="button" class="btn btn-secondary" style="font-size:10px;padding:2px 6px;" onclick="aiKbRelation('${r.id}','confirm')">Confirm</button>`}<button type="button" class="btn btn-secondary" style="font-size:10px;padding:2px 6px;" onclick="aiKbRelation('${r.id}','remove')">Remove</button></div>`).join('') : '<div style="font-size:11px;color:#94A3B8;">No related sheets found.</div>';
    return `<div style="flex-basis:100%;margin-top:6px;padding:10px;border:1px solid #C7D2FE;border-radius:6px;background:#fff;display:flex;flex-direction:column;gap:8px;">
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;">${field('sheet_number', 'Sheet / Section / RFI #')}${field('title', 'Title')}${field('discipline', 'Discipline')}${field('revision', 'Revision')}${field('building', 'Building')}${field('floor', 'Floor')}</div>
      <div><div style="font-size:11px;font-weight:700;color:#3730A3;margin-bottom:4px;">Related sheets</div>${relRows}
        <div style="display:flex;gap:6px;margin-top:6px;"><input id="aiKbNewRel" placeholder="Add sheet, e.g. E201" style="padding:4px 6px;border:1px solid #CBD5E1;border-radius:5px;font-size:11px;width:150px;"><button type="button" class="btn btn-secondary" style="font-size:10px;padding:3px 7px;" onclick="aiKbAddRelation('${d.id}')">Add</button></div></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
        <button type="button" class="btn btn-primary" style="font-size:11px;padding:5px 10px;" onclick="aiKbSaveMeta('${d.id}')">Confirm data</button>
        <button type="button" class="btn btn-secondary" style="font-size:11px;padding:5px 10px;" onclick="aiKbToggleCurrent('${d.id}')">${d.is_current_revision ? 'Unmark current revision' : 'Mark as current revision'}</button>
        <button type="button" class="btn btn-secondary" style="font-size:11px;padding:5px 10px;" onclick="aiKbEdit(null)">Close</button>
        <span style="font-size:11px;color:#64748B;">Confirming the data and marking the current revision are separate decisions.</span>
      </div></div>`;
  }

  function render() {
    const host = document.getElementById('aiKnowledgeBaseHost');
    if (!host) return;
    if (!canManage()) { host.style.display = 'none'; host.innerHTML = ''; return; }
    host.style.display = '';
    const counts = Object.fromEntries(CATEGORIES.map(c => [c.id, documents.filter(d => d.category === c.id).length]));
    const tabs = CATEGORIES.map(c => `<button type="button" class="btn ${c.id === activeCategory ? 'btn-primary' : 'btn-secondary'}" style="font-size:11px;padding:5px 10px;" onclick="aiKbSetCategory('${c.id}')">${esc(c.label)} (${counts[c.id]})</button>`).join('');
    const list = documents.filter(d => d.category === activeCategory);
    const rows = list.length ? list.map(d => `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border:1px solid #E2E8F0;border-radius:6px;background:#F8FAFC;font-size:12px;">
        <strong style="flex:1;min-width:180px;overflow-wrap:anywhere;color:#1E293B;">${esc(d.file_name)}</strong>
        <span style="color:#64748B;">${d.page_count ? `${d.page_count} page${d.page_count === 1 ? '' : 's'}` : '—'}</span>
        <span style="color:#64748B;">${d.created_at && !isNaN(Date.parse(d.created_at)) ? new Date(d.created_at).toLocaleDateString() : ''}</span>
        ${chip(d.status)}${progress(d)}${d.error ? `<span style="color:#B91C1C;font-size:11px;">${esc(d.error)}</span>` : ''}
        <button type="button" class="btn btn-secondary" style="font-size:11px;padding:4px 8px;" onclick="aiKbOpen('${d.id}')">View</button>
        ${d.status === 'ready' || d.status === 'needs_review' || d.status === 'error' ? `<button type="button" class="btn btn-secondary" style="font-size:11px;padding:4px 8px;" onclick="aiKbEdit('${d.id}')">Review</button>` : ''}
        ${d.status === 'error' ? `<button type="button" class="btn btn-secondary" style="font-size:11px;padding:4px 8px;" onclick="aiKbRetry('${d.id}')">Retry</button>` : ''}
        ${d.status === 'pending' || d.status === 'processing' ? `<button type="button" class="btn btn-primary" style="font-size:11px;padding:4px 8px;" title="Read the pending pages now instead of waiting for the next run" onclick="aiKbReadNow(this)">▶ Read now</button>` : ''}
        <button type="button" class="btn btn-secondary" style="font-size:11px;padding:4px 8px;" title="Read this document again with page images" onclick="aiKbReread(['${d.id}'])">Re-read</button>
        <button type="button" class="btn btn-danger" style="font-size:11px;padding:4px 8px;" onclick="aiKbDelete('${d.id}')">Remove</button>
        ${metaLine(d)}${editor(d)}
      </div>`).join('') : `<div style="font-size:12px;color:#94A3B8;padding:6px 0;">No ${esc(CATEGORIES.find(c => c.id === activeCategory).label)} uploaded yet.</div>`;
    const review = documents.filter(d => d.status === 'needs_review' || d.status === 'error').length;
    const busyCount = documents.filter(d => d.status === 'pending' || d.status === 'processing').length;
    // Changes that may affect the takeoff: RFIs that name sheets, and sheets
    // that exist in more than one revision.
    const rfiChanges = documents.filter(d => d.category === 'rfi').map(d => {
      const sheets = [...new Set(relations.filter(r => r.from_document_id === d.id && r.relation === 'affects').map(r => r.to_sheet).filter(Boolean))];
      return sheets.length ? `<li><b>${esc(d.sheet_number || d.file_name)}</b> affects ${sheets.map(esc).join(', ')}</li>` : '';
    }).filter(Boolean);
    const bySheet = new Map(); documents.filter(d => d.category === 'drawings' && d.sheet_number).forEach(d => { const k = String(d.sheet_number).trim().toUpperCase(); (bySheet.get(k) || bySheet.set(k, []).get(k)).push(d); });
    const revChanges = [...bySheet.entries()].filter(([, list]) => list.length > 1).map(([sheet, list]) => { const cur = list.find(d => d.is_current_revision); const prev = list.filter(d => d !== cur).map(d => `Rev ${esc(String(d.revision || '?').replace(/^\s*rev(ision)?\.?\s*/i, ''))}`); return `<li><b>${esc(sheet)}</b>: ${cur ? `current Rev ${esc(String(cur.revision || '?').replace(/^\s*rev(ision)?\.?\s*/i, ''))}` : '<span style="color:#B45309;">no revision marked as current</span>'} · also uploaded: ${prev.join(', ')}</li>`; });
    const changeAlert = (rfiChanges.length || revChanges.length) ? `<div style="padding:7px 10px;border:1px solid #FDE68A;background:#FFFBEB;color:#92400E;border-radius:6px;font-size:12px;"><b>Changes to check against the takeoff</b> — review the models drawn from these sheets.${rfiChanges.length ? `<div style="margin-top:4px;">RFIs</div><ul style="margin:2px 0 0 16px;padding:0;">${rfiChanges.join('')}</ul>` : ''}${revChanges.length ? `<div style="margin-top:4px;">Sheets with several revisions</div><ul style="margin:2px 0 0 16px;padding:0;">${revChanges.join('')}</ul>` : ''}</div>` : '';
    const alerts = (review ? `<div style="padding:7px 10px;border:1px solid #FDBA74;background:#FFF7ED;color:#9A3412;border-radius:6px;font-size:12px;">⚠️ ${review} document(s) need review. Open them with <b>Review</b> to correct or confirm the data.</div>` : '') + (busyCount ? `<div style="padding:7px 10px;border:1px solid #BFDBFE;background:#EFF6FF;color:#1D4ED8;border-radius:6px;font-size:12px;">⏳ The AI is reading ${busyCount} document(s) in the background. You can close Setup; it keeps going.</div>` : '') + changeAlert;
    const missing = tableMissing ? `<div style="padding:8px 10px;border:1px solid #FCD34D;background:#FFFBEB;color:#92400E;border-radius:6px;font-size:12px;">The AI Knowledge Base tables are not in Supabase yet. Run <strong>20261104_ai_knowledge_base.sql</strong> in the Supabase SQL editor, then reopen Setup.</div>` : '';
    host.setAttribute('data-no-translate', '');
    host.innerHTML = `<details id="aiKnowledgeBaseDetails" open style="border:1px solid #C7D2FE;border-radius:8px;overflow:hidden;background:#F8F9FF;margin-top:10px;">
      <summary style="padding:10px 14px;cursor:pointer;font-weight:700;color:#3730A3;font-size:13px;">🤖 AI Knowledge Base <span style="font-weight:400;color:#64748B;font-size:11px;">· documents the AI assistant will use for this project</span></summary>
      <div style="padding:14px;display:flex;flex-direction:column;gap:10px;background:#fff;">
        ${missing}${alerts}
        <div style="display:flex;gap:6px;flex-wrap:wrap;">${tabs}</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <label class="btn btn-secondary" style="font-size:11px;padding:6px 10px;cursor:pointer;${tableMissing ? 'opacity:.5;pointer-events:none;' : ''}">📎 Upload PDFs to ${esc(CATEGORIES.find(c => c.id === activeCategory).label)}<input id="aiKbInput" type="file" multiple accept="application/pdf,.pdf" onchange="aiKbUpload(this)" style="display:none"></label>
          <button type="button" class="btn btn-secondary" style="font-size:11px;padding:6px 10px;" title="Ask 5 questions with known answers and score the assistant" onclick="aiKbTest(this)">✔ Test assistant</button> ${list.length ? `<button type="button" class="btn btn-secondary" style="font-size:11px;padding:6px 10px;" onclick="aiKbRereadAll()">↻ Re-read all ${esc(CATEGORIES.find(c => c.id === activeCategory).label)}</button>` : ''}
          <span id="aiKbMessage" style="font-size:11px;color:#475569;">Files are stored privately for this project only. Identical files are skipped.</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;">${rows}</div>
      </div></details>`;
  }

  async function refresh() { await load(); render(); }

  async function upload(input) {
    if (!canManage()) return;
    const files = Array.from(input?.files || []); if (input) input.value = '';
    const sb = client(); const pid = projectId(); const category = activeCategory;
    const msg = () => document.getElementById('aiKbMessage');
    if (!files.length || !sb || !pid) return;
    let done = 0, skipped = 0, failed = 0;
    for (const file of files) {
      const m = msg(); if (m) { m.textContent = `Uploading ${done + skipped + failed + 1} of ${files.length}: ${file.name}…`; m.style.color = '#1D4ED8'; }
      try {
        if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) { failed++; continue; }
        const buffer = await file.arrayBuffer();
        const hash = await sha256(buffer);
        const existing = await sb.from('ai_documents').select('id').eq('project_id', pid).eq('sha256', hash).limit(1);
        if (existing.data?.length) { skipped++; continue; }
        const pages = await pageCount(buffer);
        const path = `${pid}/${category}/${hash.slice(0, 12)}_${safeName(file.name)}`;
        const up = await sb.storage.from(BUCKET).upload(path, file, { contentType: 'application/pdf', upsert: false });
        if (up.error && !/exists/i.test(up.error.message || '')) throw up.error;
        const ins = await sb.from('ai_documents').insert({ project_id: pid, category, file_name: file.name, storage_path: path, mime_type: 'application/pdf', size_bytes: file.size, sha256: hash, page_count: pages, status: 'pending' }).select('id').single();
        if (ins.error) throw ins.error;
        if (pages) {
          const pdf = await openPdf(buffer);
          for (let n = 1; n <= pages; n++) {
            const m2 = msg(); if (m2) m2.textContent = `Preparing ${file.name} · page ${n} of ${pages}…`;
            const images = await renderPageImages(pdf, n, pid, ins.data.id);
            const r = await sb.from('ai_document_pages').insert({ project_id: pid, document_id: ins.data.id, page_number: n, extracted: { images } });
            if (r.error) throw r.error;
          }
          try { pdf.destroy(); } catch (_) {}
        }
        done++;
      } catch (error) {
        failed++; console.error('AI Knowledge Base upload failed', file.name, error);
      }
    }
    await refresh();
    const m = msg(); if (m) { m.textContent = `✓ ${done} uploaded${skipped ? ` · ${skipped} already in the project (skipped)` : ''}${failed ? ` · ${failed} failed (PDF only; check the console)` : ''}. The AI will read them in the background (about one page every few seconds).`; m.style.color = failed ? '#B91C1C' : '#15803D'; }
  }

  // Re-read: render the page images again and send the document back to the AI queue.
  async function reread(ids) {
    const sb = client(); const pid = projectId(); if (!canManage() || !sb || !pid) return;
    const m = () => document.getElementById('aiKbMessage');
    let done = 0;
    for (const id of ids) {
      const d = documents.find(x => x.id === id); if (!d) continue;
      try {
        const mm = m(); if (mm) { mm.textContent = `Preparing ${d.file_name} (${done + 1}/${ids.length})…`; mm.style.color = '#1D4ED8'; }
        const signed = await sb.storage.from(BUCKET).createSignedUrl(d.storage_path, 600);
        const buffer = await (await fetch(signed.data.signedUrl)).arrayBuffer();
        const pdf = await openPdf(buffer); const total = pdf.numPages;
        for (let n = 1; n <= total; n++) {
          const images = await renderPageImages(pdf, n, pid, id);
          const existing = await sb.from('ai_document_pages').select('id').eq('document_id', id).eq('page_number', n).maybeSingle();
          const row = { status: 'pending', attempts: 0, error: null, extracted: { images }, updated_at: new Date().toISOString() };
          const r = existing.data ? await sb.from('ai_document_pages').update(row).eq('id', existing.data.id) : await sb.from('ai_document_pages').insert({ project_id: pid, document_id: id, page_number: n, ...row });
          if (r.error) throw r.error;
        }
        try { pdf.destroy(); } catch (_) {}
        await sb.from('ai_documents').update({ status: 'pending', error: null, page_count: total }).eq('id', id);
        done++;
      } catch (error) { console.error('Re-read failed', d.file_name, error); }
    }
    await refresh();
    const mm = m(); if (mm) { mm.textContent = `✓ ${done} document(s) sent back to the AI with page images.`; mm.style.color = '#15803D'; }
  }
  async function openDoc(id) {
    const d = documents.find(x => x.id === id); const sb = client(); if (!d || !sb) return;
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(d.storage_path, 600);
    if (error || !data?.signedUrl) { if (typeof toast === 'function') toast('❌ Could not open the document'); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
  }

  async function removeDoc(id) {
    if (!canManage()) return;
    const d = documents.find(x => x.id === id); const sb = client(); if (!d || !sb) return;
    if (!confirm(`Remove "${d.file_name}" from the AI Knowledge Base? The AI will stop using it. This cannot be undone.`)) return;
    const del = await sb.from('ai_documents').delete().eq('id', id);
    if (del.error) { if (typeof toast === 'function') toast(`❌ ${del.error.message}`); return; }
    await sb.storage.from(BUCKET).remove([d.storage_path]);
    await refresh();
  }

  async function saveMeta(id) {
    const sb = client(); if (!canManage() || !sb) return;
    const val = k => (document.getElementById(`aiKbEdit_${k}`)?.value || '').trim() || null;
    const patch = { sheet_number: val('sheet_number'), title: val('title'), discipline: val('discipline'), revision: val('revision'), building: val('building'), floor: val('floor'), metadata_confirmed: true, status: 'ready', updated_at: new Date().toISOString() };
    const r = await sb.from('ai_documents').update(patch).eq('id', id);
    if (r.error) { if (typeof toast === 'function') toast(`❌ ${r.error.message}`); return; }
    editingId = null; await refresh(); if (typeof toast === 'function') toast('✅ Document data confirmed');
  }
  async function toggleCurrent(id) {
    const sb = client(); const d = documents.find(x => x.id === id); if (!canManage() || !sb || !d) return;
    const next = !d.is_current_revision;
    if (next && !confirm(`Mark "${d.file_name}" as the CURRENT revision${d.sheet_number ? ` of ${d.sheet_number}` : ''}? Other documents with the same sheet stop being current; they are kept as previous revisions.`)) return;
    if (next && d.sheet_number) { const others = documents.filter(x => x.id !== id && x.is_current_revision && x.sheet_number && x.sheet_number.toUpperCase() === d.sheet_number.toUpperCase()); for (const o of others) await sb.from('ai_documents').update({ is_current_revision: false }).eq('id', o.id); }
    const r = await sb.from('ai_documents').update({ is_current_revision: next, current_approved_at: next ? new Date().toISOString() : null }).eq('id', id);
    if (r.error) { if (typeof toast === 'function') toast(`❌ ${r.error.message}`); return; }
    await refresh();
  }
  async function retry(id) {
    const sb = client(); if (!canManage() || !sb) return;
    await sb.from('ai_document_pages').update({ status: 'pending', attempts: 0, error: null }).eq('document_id', id).eq('status', 'error');
    await sb.from('ai_documents').update({ status: 'pending', error: null }).eq('id', id);
    await refresh();
  }
  async function relationAction(id, action) {
    const sb = client(); if (!canManage() || !sb) return;
    const r = action === 'remove' ? await sb.from('ai_relations').delete().eq('id', id) : await sb.from('ai_relations').update({ confirmed: true }).eq('id', id);
    if (r.error) { if (typeof toast === 'function') toast(`❌ ${r.error.message}`); return; }
    await refresh();
  }
  async function addRelation(id) {
    const sb = client(); const d = documents.find(x => x.id === id); const input = document.getElementById('aiKbNewRel');
    const sheet = String(input?.value || '').trim().toUpperCase(); if (!canManage() || !sb || !d || !sheet) return;
    const target = documents.find(x => x.id !== id && String(x.sheet_number || '').toUpperCase() === sheet);
    const r = await sb.from('ai_relations').insert({ project_id: projectId(), from_document_id: id, to_document_id: target?.id || null, to_sheet: sheet, relation: d.category === 'rfi' ? 'affects' : 'references', source: 'manual', confirmed: true });
    if (r.error) { if (typeof toast === 'function') toast(`❌ ${r.error.message}`); return; }
    await refresh();
  }

  window.aiKbReread = ids => reread(ids).catch(error => console.error(error));
  window.aiKbRereadAll = () => { const ids = documents.filter(d => d.category === activeCategory).map(d => d.id); if (ids.length && confirm(`Read again ${ids.length} document(s) with page images? Confirmed data is kept.`)) reread(ids); };
  window.aiKbEdit = id => { editingId = id; render(); };
  window.aiKbSaveMeta = id => saveMeta(id);
  window.aiKbToggleCurrent = id => toggleCurrent(id);
  window.aiKbRetry = id => retry(id);
  // ▶ Read now: process pending pages right away (one call ≈ 1-2 pages).
  window.aiKbReadNow = async btn => {
    if (btn) { btn.disabled = true; btn.textContent = 'Reading…'; }
    try {
      const token = window.getAccessToken ? await window.getAccessToken() : null;
      const r = await fetch('/.netlify/functions/ai-process-now', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: (typeof SUPABASE_KEY !== 'undefined' ? SUPABASE_KEY : '') }, body: JSON.stringify({ projectId: projectId() }) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.error || `Error ${r.status}`);
      if (typeof toast === 'function') toast('Page read. Tap again to keep reading.');
    } catch (error) { if (typeof toast === 'function') toast(`❌ ${error.message}`); }
    await load(); render();
  };
  // ✔ Test assistant: known questions → score.
  const TESTS = [
    { q: '¿A qué altura van los receptáculos?', ok: /1'\s*-?\s*6|18\s*"|18 ?in/i },
    { q: '¿Cuál es el calibre mínimo de cable?', ok: /#\s*12/ },
    { q: '¿Qué cable lleva el range en el panel A1?', ok: /#\s*6/ },
    { q: '¿Qué breaker lleva el range en el panel A1?', ok: /50\s*A|50 ?amp|2P\s*50|50\s*\/\s*2/i },
    { q: '¿Qué cable lleva el range en el panel C1?', ok: /#\s*6/ }
  ];
  window.aiKbTest = async btn => {
    if (btn) { btn.disabled = true; btn.textContent = 'Testing… 0/5'; }
    const token = window.getAccessToken ? await window.getAccessToken() : null;
    const results = [];
    for (const [i, t] of TESTS.entries()) {
      let answer = ''; let pass = false;
      try {
        const r = await fetch('/.netlify/functions/ai-chat', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: (typeof SUPABASE_KEY !== 'undefined' ? SUPABASE_KEY : '') }, body: JSON.stringify({ projectId: projectId(), question: t.q, test: true }) });
        const b = await r.json().catch(() => ({})); answer = b.answer || b.error || `Error ${r.status}`; pass = r.ok && t.ok.test(answer) && !/^no aparece/i.test(answer);
      } catch (error) { answer = error.message; }
      results.push({ q: t.q, pass, answer });
      if (btn) btn.textContent = `Testing… ${i + 1}/5`;
    }
    if (btn) { btn.disabled = false; btn.textContent = '✔ Test assistant'; }
    const score = results.filter(r => r.pass).length;
    alertBox(`Assistant test: ${score} of ${results.length} correct`, results.map(r => `${r.pass ? '✅' : '❌'} ${r.q}\n   ${String(r.answer).split('\n')[0].slice(0, 140)}`).join('\n\n'));
  };
  function alertBox(title, text) {
    const box = document.createElement('div');
    box.setAttribute('data-no-translate', '');
    box.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:2147483001;display:flex;align-items:center;justify-content:center;padding:16px;';
    box.innerHTML = `<div style="background:#fff;border-radius:10px;max-width:620px;width:100%;max-height:80vh;overflow:auto;padding:16px;font-size:13px;"><strong style="font-size:15px;">${esc(title)}</strong><pre style="white-space:pre-wrap;font-family:inherit;margin:10px 0;">${esc(text)}</pre><button type="button" class="btn btn-primary">Close</button></div>`;
    box.querySelector('button').onclick = () => box.remove(); document.body.appendChild(box);
  }
  window.aiKbRelation = (id, action) => relationAction(id, action);
  window.aiKbAddRelation = id => addRelation(id);
  window.aiKbRender = () => { render(); refresh().catch(error => console.warn('AI Knowledge Base', error)); };
  window.aiKbSetCategory = id => { activeCategory = id; render(); };
  window.aiKbUpload = input => upload(input).catch(error => console.error(error));
  window.aiKbOpen = id => openDoc(id);
  window.aiKbDelete = id => removeDoc(id);

  // ---------------- Floating AI assistant (stage 3) ----------------
  let chatConversationId = null; let chatBusy = false; let chatRecognition = null;
  function chatContext() {
    const ctx = { tab: (document.querySelector('.tab-main.active')?.textContent || '').trim().slice(0, 40) };
    try { if (typeof quantityCurrentUnit !== 'undefined' && quantityCurrentUnit) { ctx.unit = quantityCurrentUnit.apt; ctx.building = quantityCurrentUnit.building; ctx.floor = quantityCurrentUnit.floor; ctx.system = quantityCurrentSystem; } } catch (_) {}
    return ctx;
  }
  function chatEnsure() {
    if (document.getElementById('aiChatFab')) return;
    const style = document.createElement('style');
    style.textContent = `#aiChatFab{position:fixed;right:calc(18px + env(safe-area-inset-right,0px));bottom:calc(84px + env(safe-area-inset-bottom,0px));z-index:10080;width:54px;height:54px;border-radius:50%;border:0;background:#3730A3;color:#fff;font-size:24px;cursor:pointer;box-shadow:0 6px 18px rgba(15,23,42,.3)}
#aiChatPanel{position:fixed;right:calc(18px + env(safe-area-inset-right,0px));bottom:calc(150px + env(safe-area-inset-bottom,0px));z-index:10080;width:min(410px,calc(100vw - 36px));height:min(640px,calc(100vh - 190px));height:min(640px,calc(100dvh - 190px));background:#fff;border:1px solid #C7D2FE;border-radius:12px;box-shadow:0 14px 36px rgba(15,23,42,.25);display:flex;flex-direction:column;overflow:hidden;font-size:13px}
#aiChatPanel[hidden]{display:none}
#aiChatPanel .h{padding:10px 12px;background:#EEF2FF;border-bottom:1px solid #C7D2FE;display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
#aiChatPanel .h small{display:block;color:#64748B;font-size:11px;margin-top:2px}
#aiChatMsgs{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
.aic-m{max-width:90%;padding:8px 11px;border-radius:10px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere}
.aic-u{align-self:flex-end;background:#3730A3;color:#fff}.aic-a{align-self:flex-start;background:#F1F5F9;color:#0F172A}
.aic-cite{display:inline-block;margin:4px 4px 0 0;padding:2px 7px;border:1px solid #C7D2FE;border-radius:5px;background:#fff;color:#3730A3;font-size:11px;cursor:pointer}
#aiChatForm{display:flex;gap:6px;padding:9px;border-top:1px solid #E2E8F0}
#aiChatInput{flex:1;min-width:0;padding:9px 10px;border:1px solid #CBD5E1;border-radius:8px;font:inherit;font-size:16px}
#aiChatRec{flex:1;display:none;align-items:center;justify-content:space-between;gap:10px}#aiChatRec span{flex:1;font-weight:600;color:#B91C1C;font-variant-numeric:tabular-nums}#aiChatRecDel{background:#F1F5F9!important}#aiChatRecSend{background:#0084FF!important;color:#fff;min-width:44px;min-height:40px;border-radius:50%!important}
#aiChatForm button{border:0;border-radius:8px;padding:0 12px;cursor:pointer;font-weight:600}
.aic-hbtn{border:1px solid #C7D2FE;background:#fff;color:#3730A3;border-radius:6px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer}
.aic-h{display:flex;align-items:center;gap:6px;padding:8px 10px;border:1px solid #E2E8F0;border-radius:8px;cursor:pointer;background:#fff}
.aic-h:hover{background:#EEF2FF}.aic-h b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:#1E293B}
.aic-h small{color:#64748B;font-size:11px;white-space:nowrap}
@media (max-width:600px){
#aiChatPanel{inset:0;right:0;left:0;top:0;bottom:0;width:100%;max-width:100%;height:100%;height:100dvh;border-radius:0;border:0;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);box-sizing:border-box}
#aiChatPanel .h{padding:12px 14px}
#aiChatPanel .h strong{font-size:16px}
.aic-hbtn{padding:6px 10px;font-size:12px}
#aiChatPanel .h button[aria-label="Close"]{font-size:28px!important;padding:0 4px}
#aiChatMsgs{padding:12px 14px;font-size:15px}
.aic-m{max-width:94%}
.aic-cite{font-size:12px;padding:4px 8px}
#aiChatForm{padding:10px 12px calc(10px + env(safe-area-inset-bottom,0px))}
#aiChatForm button{min-height:44px;padding:0 14px}
body.aic-open #aiChatFab{display:none}
body.aic-open{overflow:hidden;position:fixed;width:100%;height:100%}
#aiChatPanel{position:fixed!important;z-index:2147483000!important;background:#fff!important;box-shadow:none;height:var(--aic-vh,100dvh)!important;top:var(--aic-top,0px)!important;bottom:auto!important;overscroll-behavior:contain}
#aiChatPanel .h{background:#fff;border-bottom:1px solid #E4E6EB;position:sticky;top:0}
#aiChatMsgs{background:#F0F2F5;gap:6px;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
.aic-m{max-width:80%;padding:9px 13px;border-radius:18px;box-shadow:0 1px 1px rgba(0,0,0,.06)}
.aic-u{background:#0084FF;border-bottom-right-radius:5px}.aic-a{background:#fff;border-bottom-left-radius:5px}
#aiChatForm{align-items:center;gap:8px;background:#fff}
#aiChatInput{border-radius:22px;padding:10px 16px;background:#F0F2F5;border-color:transparent}
#aiChatForm button{border-radius:50%;min-width:44px;width:44px;padding:0}
#aiChatForm button[type=submit]{font-size:0;background:#0084FF!important}#aiChatForm button[type=submit]::after{content:'➤';font-size:18px}
}
@media (min-width:601px) and (pointer:coarse){#aiChatPanel{height:min(560px,calc(100dvh - 190px))}}
@media (max-width:600px){#aiChatFab{bottom:calc(76px + env(safe-area-inset-bottom,0px))}}`;
    document.head.appendChild(style);
    const fab = document.createElement('button'); fab.id = 'aiChatFab'; fab.type = 'button'; fab.title = 'AI assistant'; fab.setAttribute('aria-label', 'Open the AI assistant'); fab.textContent = '💬';
    const panel = document.createElement('section'); panel.id = 'aiChatPanel'; panel.hidden = true; panel.setAttribute('data-no-translate', '');
    panel.innerHTML = `<div class="h"><div><strong style="color:#3730A3;">AI Assistant</strong><small id="aiChatCtx"></small></div><div style="display:flex;gap:6px;align-items:center;"><button type="button" class="aic-hbtn" onclick="aiChatNew()">＋ New chat</button><button type="button" class="aic-hbtn" id="aiChatHistBtn" onclick="aiChatHistory()">🕘 History</button><button type="button" aria-label="Close" onclick="aiChatToggle(false)" style="border:0;background:none;cursor:pointer;font-size:20px;color:#64748B;">×</button></div></div>
      <div id="aiChatMsgs"></div>
      <form id="aiChatForm"><button type="button" id="aiChatMic" title="Voice note" style="background:#EEF2FF;color:#3730A3;">🎤</button><input id="aiChatInput" autocomplete="off" placeholder="Ask about drawings, specs, RFIs, code…"><button type="submit" style="background:#3730A3;color:#fff;">Send</button></form>`;
    document.body.appendChild(fab); document.body.appendChild(panel);
    fab.onclick = () => aiChatToggle();
    panel.querySelector('#aiChatForm').onsubmit = event => { event.preventDefault(); chatAsk(); };
    panel.querySelector('#aiChatMic').onclick = chatMic;
    chatAdd('a', /^es/i.test(document.documentElement.lang || (()=>{try{return localStorage.getItem('cfg_language')}catch(_){return ''}})() || '') ? 'Asistente técnico de Identus 50. Consulte planos, specs, RFIs o NEC/FBC.' : 'Identus 50 technical assistant. Ask about drawings, specs, RFIs or NEC/FBC.');
  }
  function chatAdd(who, text, citations) {
    const box = document.getElementById('aiChatMsgs'); if (!box) return null;
    const el = document.createElement('div'); el.className = `aic-m aic-${who}`; el.textContent = text;
    if (citations?.length) {
      const wrap = document.createElement('div');
      const seenDocs = new Set(); citations.filter(c => { const k = `${c.documentId || c.sheet}|${c.page || 1}`; if (seenDocs.has(k)) return false; seenDocs.add(k); return true; }).forEach(c => { const b = document.createElement('span'); b.className = 'aic-cite'; b.title = 'Open document'; b.textContent = `${c.sheet || c.file || ''}${c.revision ? ` · Rev ${String(c.revision).replace(/^\s*rev(ision)?\.?\s*/i, '')}` : ''} · p.${c.page || 1}${c.current ? ' · current' : ''}`; b.onclick = () => chatOpenCitation(c); wrap.appendChild(b); });
      el.appendChild(wrap);
    }
    box.appendChild(el); box.scrollTop = box.scrollHeight; return el;
  }
  async function chatOpenCitation(c) {
    const sb = client(); if (!sb || !c.documentId) return;
    // PDFs open in a layer on top of the app (see chatDocOverlay). Other files
    // open in a new tab, opened right away (inside the tap) so it is not blocked.
    const knownPath = documents.find(d => d.id === c.documentId)?.storage_path;
    const tab = (!knownPath || !/\.pdf$/i.test(knownPath)) ? window.open('about:blank', '_blank') : null;
    let path = documents.find(d => d.id === c.documentId)?.storage_path;
    if (!path) { const r = await sb.from('ai_documents').select('storage_path').eq('id', c.documentId).maybeSingle(); path = r.data?.storage_path; }
    if (!path) { tab?.close(); return; }
    const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 600);
    if (!data?.signedUrl) { tab?.close(); return; }
    // PDFs open in a new tab with the whole document, already at the cited
    // page (iPad browsers ignore "#page=N"). Other files open as before.
    const title = `${c.sheet || c.file || 'Document'}${c.revision ? ` · Rev ${c.revision}` : ''}`;
    // Computers: the browser's own PDF viewer (pinch/trackpad zoom) opens at
    // the cited page with "#page=N". iPad/iPhone browsers ignore "#page=N",
    // so there the app's viewer opens the whole document at that page.
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const page = String(Number(c.page) || 1);
    // Every device uses the app's viewer: opens at the cited page, pinch to
    // zoom and one finger to move (iPad browsers ignore "#page=N").
    void isIOS;
    const target = !/\.pdf$/i.test(path) ? data.signedUrl
      : `pdf-viewer.html#${new URLSearchParams({ b: BUCKET, f: path, p: page, t: title }).toString()}`;
    if (/\.pdf$/i.test(path)) { tab?.close(); chatDocOverlay(target, title); return; }
    if (tab) tab.location.href = target; else window.open(target, '_blank');
  }
  // Document layer on top of the app: the dashboard and the chat stay alive
  // underneath, so closing it (button, swipe from the left edge, or the
  // browser/iPad back gesture) returns exactly where the user was.
  function chatDocOverlay(url, title) {
    document.getElementById('aiDocLayer')?.remove();
    const es = /^es/i.test(document.documentElement.lang || (() => { try { return localStorage.getItem('cfg_language'); } catch (_) { return ''; } })() || '');
    const layer = document.createElement('div'); layer.id = 'aiDocLayer'; layer.setAttribute('data-no-translate', '');
    layer.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#0F172A;display:flex;flex-direction:column;';
    const bar = document.createElement('div');
    bar.style.cssText = 'flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:8px 12px;padding-top:max(8px,env(safe-area-inset-top));background:#0F172A;color:#fff;';
    const back = document.createElement('button'); back.type = 'button'; back.textContent = es ? '‹ Volver al chat' : '‹ Back to chat';
    back.style.cssText = 'border:0;border-radius:8px;background:#fff;color:#0F172A;font-weight:700;font-size:15px;padding:9px 14px;cursor:pointer;';
    const name = document.createElement('b'); name.textContent = title || ''; name.style.cssText = 'flex:1;min-width:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    bar.append(back, name);
    const frame = document.createElement('iframe'); frame.src = url; frame.title = title || 'Document'; frame.style.cssText = 'flex:1 1 auto;width:100%;border:0;background:#334155;';
    // Invisible strip on the left edge: swipe right to close.
    const edge = document.createElement('div'); edge.style.cssText = 'position:absolute;left:0;bottom:0;width:22px;top:56px;z-index:2;touch-action:none;';
    let sx = null;
    const close = (fromPop) => { document.removeEventListener('keydown', onKey); window.removeEventListener('popstate', onPop); layer.remove(); if (!fromPop && history.state?.aiDoc) history.back(); };
    const onPop = () => close(true);
    const onKey = e => { if (e.key === 'Escape') close(); };
    edge.addEventListener('touchstart', e => { sx = e.touches[0].clientX; }, { passive: true });
    edge.addEventListener('touchmove', e => { if (sx !== null && e.touches[0].clientX - sx > 50) { sx = null; close(); } }, { passive: true });
    edge.addEventListener('touchend', () => { sx = null; });
    back.onclick = () => close();
    layer.append(bar, frame, edge); document.body.appendChild(layer);
    try { history.pushState({ aiDoc: 1 }, '', location.href); } catch (_) {}
    window.addEventListener('popstate', onPop); document.addEventListener('keydown', onKey);
  }
  // Takeoff: count symbols on the chosen sheet, one quarter per call in parallel.
  async function chatTakeoff(t, question, waiting, token) {
    const label = `${t.sheet || t.file}${t.revision ? ` · Rev ${t.revision}` : ''} · p.${t.page}`;
    waiting.textContent = `Contando símbolos en ${label}… (≈20 s)`;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: (typeof SUPABASE_KEY !== 'undefined' ? SUPABASE_KEY : '') };
    const call = part => fetch('/.netlify/functions/ai-takeoff', { method: 'POST', headers, body: JSON.stringify({ projectId: projectId(), documentId: t.documentId, page: t.page, part, request: question }) }).then(async r => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error || `Error ${r.status}`); return b; });
    const results = await Promise.allSettled([1, 2, 3, 4].map(call));
    const ok = results.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (!ok.length) throw new Error(results[0].reason?.message || 'The count failed.');
    const totals = new Map();
    ok.forEach(r => (r.items || []).forEach(i => { const k = `${i.symbol}${i.tag ? ` (${i.tag})` : ''}`.trim(); totals.set(k, (totals.get(k) || 0) + i.count); }));
    const failed = results.length - ok.length;
    const lines = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `• ${k}: ${n}`);
    const answer = (lines.length ? `Takeoff en ${t.sheet || t.file}:\n${lines.join('\n')}` : `No encontré esos símbolos en el área pedida en ${t.sheet || t.file}.`)
      + `\n⚠️ Conteo por IA: verifícalo en el plano antes de usarlo.${failed ? ` ${failed} de 4 partes del plano no se pudieron leer; el total puede estar incompleto.` : ''}`;
    const citations = [{ ref: 'S1', documentId: t.documentId, page: t.page, sheet: t.sheet, file: t.file, revision: t.revision }];
    waiting.remove(); chatAdd('a', answer, citations);
    fetch('/.netlify/functions/ai-takeoff', { method: 'POST', headers, body: JSON.stringify({ projectId: projectId(), save: true, conversationId: chatConversationId, question, answer, citations }) }).then(r => r.json()).then(b => { if (b?.conversationId) chatConversationId = b.conversationId; }).catch(() => {});
  }
  async function chatAsk(voice) {
    const input = document.getElementById('aiChatInput'); const question = voice ? '' : String(input?.value || '').trim();
    if ((!question && !voice) || chatBusy) return;
    chatBusy = true; if (!voice) input.value = ''; const mine = chatAdd('u', question || '🎤 …'); const waiting = chatAdd('a', '…');
    try {
      const token = window.getAccessToken ? await window.getAccessToken() : null;
      if (!token) throw new Error('Your session expired. Sign in again.');
      const response = await fetch('/.netlify/functions/ai-chat', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: (typeof SUPABASE_KEY !== 'undefined' ? SUPABASE_KEY : '') }, body: JSON.stringify({ projectId: projectId(), question, ...(voice || {}), conversationId: chatConversationId, context: chatContext(), stream: true }) });
      // Streamed answer: show the text as it arrives, then the final checked version.
      let body = {};
      if (response.ok && /ndjson/.test(response.headers.get('content-type') || '') && response.body) {
        const reader = response.body.getReader(); const dec = new TextDecoder(); let buf = ''; let live = '';
        for (;;) {
          const { value, done } = await reader.read(); if (done) break;
          buf += dec.decode(value, { stream: true }); let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;
            let msg; try { msg = JSON.parse(line); } catch (_) { continue; }
            if (msg.delta) { live += msg.delta; waiting.textContent = live.replace(/\[?S\d{1,2}\]?/g, ''); const m = document.getElementById('aiChatMsgs'); if (m) m.scrollTop = m.scrollHeight; }
            if (msg.error) throw new Error(msg.error);
            if (msg.done) body = msg;
          }
        }
        if (!body.done) throw new Error('The answer was interrupted. Try again.');
      } else body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Error ${response.status}`);
      chatConversationId = body.conversationId || chatConversationId;
      if (voice && body.question) mine.textContent = `🎤 ${body.question}`;
      if (body.takeoff) { await chatTakeoff(body.takeoff, body.question || question, waiting, token); return; }
      waiting.remove(); chatAdd('a', body.answer, body.citations);
    } catch (error) { waiting.textContent = `⚠️ ${error.message}`; }
    finally { chatBusy = false; }
  }
  // Voice note (WhatsApp style): 🎤 starts recording; 🗑 discards, ➤ transcribes
  // the note into the text box so it can be checked/edited and sent as text.
  let chatRecorder = null; let chatRecDiscard = false;
  function chatRecUi(on) {
    const f = document.getElementById('aiChatForm'); if (!f) return;
    f.querySelectorAll(':scope > *:not(#aiChatRec)').forEach(el => { el.style.display = on ? 'none' : ''; });
    let bar = document.getElementById('aiChatRec');
    if (!bar) { bar = document.createElement('div'); bar.id = 'aiChatRec'; bar.innerHTML = '<button type="button" id="aiChatRecDel" title="Delete">🗑</button><span id="aiChatRecTime">🔴 0:00</span><button type="button" id="aiChatRecSend" title="Send">➤</button>'; f.appendChild(bar); bar.querySelector('#aiChatRecDel').onclick = () => { chatRecDiscard = true; chatRecorder?.stop(); }; bar.querySelector('#aiChatRecSend').onclick = () => { chatRecDiscard = false; chatRecorder?.stop(); }; }
    bar.style.display = on ? 'flex' : 'none';
  }
  // Voice note → 16 kHz mono WAV (small, and every AI service accepts it).
  async function chatToWav(blob) {
    const Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return null;
    const ctx = new Ctx(); const decoded = await ctx.decodeAudioData(await blob.arrayBuffer()); ctx.close?.();
    const rate = 16000; const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
    const src = off.createBufferSource(); src.buffer = decoded; src.connect(off.destination); src.start();
    const pcm = (await off.startRendering()).getChannelData(0);
    const buf = new ArrayBuffer(44 + pcm.length * 2); const v = new DataView(buf); const w = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
    return new Blob([buf], { type: 'audio/wav' });
  }
  async function chatMic() {
    if (chatRecorder || chatBusy) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { chatAdd('a', 'Voice notes are not available in this browser.'); return; }
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); } catch (_) { chatAdd('a', 'Microphone permission denied.'); return; }
    const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
    const rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 64000 } : undefined); const parts = []; chatRecorder = rec; chatRecDiscard = false;
    const started = Date.now(); chatRecUi(true);
    const timer = setInterval(() => { const s = Math.floor((Date.now() - started) / 1000); const t = document.getElementById('aiChatRecTime'); if (t) t.textContent = `🔴 ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; if (s >= 60) rec.stop(); }, 300);
    rec.ondataavailable = e => { if (e.data?.size) parts.push(e.data); };
    rec.onstop = async () => {
      clearInterval(timer); stream.getTracks().forEach(t => t.stop()); chatRecorder = null; chatRecUi(false);
      if (chatRecDiscard || Date.now() - started < 700 || !parts.length) return;
      const input = document.getElementById('aiChatInput'); const blob = new Blob(parts, { type: rec.mimeType || type || 'audio/webm' });
      input.value = ''; input.placeholder = 'Transcribing…'; input.disabled = true;
      try {
        const wav = await chatToWav(blob).catch(() => null); const sendBlob = wav || blob;
        const b64 = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.readAsDataURL(sendBlob); });
        const sheets = [...new Set(documents.map(d => d.metadata?.sheet_number || d.sheet_number || String(d.file_name || '').split(/[-_ .]/)[0]).filter(Boolean))].slice(0, 120).join(', ');
        // One step: the voice note is transcribed and answered in the same call;
        // the bubble shows what was understood.
        input.disabled = false; input.placeholder = 'Ask about drawings, specs, RFIs, code…';
        chatAsk({ audio: b64, audioType: sendBlob.type, sheets, lang: document.documentElement.lang || navigator.language });
      } catch (error) { chatAdd('a', `⚠️ ${error.message}`); }
      finally { input.disabled = false; input.placeholder = 'Ask about drawings, specs, RFIs, code…'; }
    };
    rec.start(1000);
  }
  // Phone: keep the chat exactly the size of the visible screen (keyboard open or not).
  if (window.visualViewport) { const fit = () => { const v = window.visualViewport; document.documentElement.style.setProperty('--aic-vh', `${v.height}px`); document.documentElement.style.setProperty('--aic-top', `${v.offsetTop}px`); const m = document.getElementById('aiChatMsgs'); if (m) m.scrollTop = m.scrollHeight; }; visualViewport.addEventListener('resize', fit); visualViewport.addEventListener('scroll', fit); fit(); }
  window.aiChatToggle = force => {
    chatEnsure(); const panel = document.getElementById('aiChatPanel');
    panel.hidden = force === undefined ? !panel.hidden : !force;
    if (!panel.hidden && !document.body.classList.contains('aic-open')) { window.__aicY = window.scrollY; document.body.style.top = `-${window.__aicY}px`; }
    const wasOpen = document.body.classList.contains('aic-open');
    document.body.classList.toggle('aic-open', !panel.hidden);
    if (panel.hidden && wasOpen) { document.body.style.top = ''; window.scrollTo(0, window.__aicY || 0); }
    if (!panel.hidden) { const c = chatContext(); document.getElementById('aiChatCtx').textContent = [c.tab, c.unit && `Unit ${c.unit}`, c.system].filter(Boolean).join(' · '); if (!matchMedia('(pointer:coarse)').matches) document.getElementById('aiChatInput').focus(); }
  };
  let chatView = 'chat';
  function chatShowForm(show) { const f = document.getElementById('aiChatForm'); if (f) f.style.display = show ? '' : 'none'; }
  window.aiChatNew = () => { chatConversationId = null; chatView = 'chat'; chatShowForm(true); const box = document.getElementById('aiChatMsgs'); if (box) box.innerHTML = ''; chatAdd('a', 'New conversation. What do you need?'); if (!matchMedia('(pointer:coarse)').matches) document.getElementById('aiChatInput')?.focus(); };
  // History: the user's own conversations for this project (RLS: only theirs).
  window.aiChatHistory = async () => {
    const sb = client(); const box = document.getElementById('aiChatMsgs'); if (!sb || !box) return;
    if (chatView === 'history') { chatView = 'chat'; chatShowForm(true); if (chatConversationId) return aiChatOpen(chatConversationId); return aiChatNew(); }
    chatView = 'history'; chatShowForm(false);
    box.innerHTML = '<div style="color:#64748B;font-size:12px;">Loading history…</div>';
    const { data, error } = await sb.from('ai_conversations').select('id,title,updated_at,created_at').eq('project_id', projectId()).order('updated_at', { ascending: false }).limit(50);
    if (chatView !== 'history') return;
    if (error) { box.innerHTML = `<div style="color:#B91C1C;font-size:12px;">${esc(error.message)}</div>`; return; }
    if (!data?.length) { box.innerHTML = '<div style="color:#64748B;font-size:12px;">No conversations yet.</div>'; return; }
    const when = v => { const d = new Date(v); return isNaN(d) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
    box.innerHTML = '<div style="font-size:11px;font-weight:700;color:#3730A3;text-transform:uppercase;letter-spacing:.05em;">Your conversations</div>' + data.map(c => `<div class="aic-h" onclick="aiChatOpen('${c.id}')"><b title="${esc(c.title || '')}">${esc(c.title || 'Conversation')}</b><small>${when(c.updated_at || c.created_at)}</small><button type="button" title="Delete" onclick="event.stopPropagation();aiChatDelete('${c.id}')" style="border:0;background:none;cursor:pointer;color:#94A3B8;font-size:14px;">🗑</button></div>`).join('');
  };
  window.aiChatOpen = async id => {
    const sb = client(); const box = document.getElementById('aiChatMsgs'); if (!sb || !box) return;
    chatView = 'chat'; chatShowForm(true); chatConversationId = id; box.innerHTML = '';
    const { data, error } = await sb.from('ai_messages').select('role,content,citations,created_at').eq('conversation_id', id).order('created_at', { ascending: true }).limit(200);
    if (error) { chatAdd('a', `⚠️ ${error.message}`); return; }
    (data || []).forEach(m => chatAdd(m.role === 'user' ? 'u' : 'a', m.content, m.role === 'assistant' ? m.citations : null));
    if (!data?.length) chatAdd('a', 'This conversation is empty.');
  };
  window.aiChatDelete = async id => {
    const sb = client(); if (!sb || !confirm('Delete this conversation? This cannot be undone.')) return;
    const r = await sb.from('ai_conversations').delete().eq('id', id);
    if (r.error) { if (typeof toast === 'function') toast(`❌ ${r.error.message}`); return; }
    if (chatConversationId === id) chatConversationId = null;
    chatView = 'chat'; window.aiChatHistory();
  };
  // Show the button to Admin / PM / Inspector, once the session role is known.
  function chatBoot(tries = 0) {
    if (canChat()) { chatEnsure(); return; }
    if (tries < 40) setTimeout(() => chatBoot(tries + 1), 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => chatBoot()); else chatBoot();
})();
