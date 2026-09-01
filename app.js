// ============================================================
// AI CONFIGURATION
// ============================================================
const AI_CONFIG = {
  endpoint: 'https://api.deepseek.com/v1/chat/completions',
  model: 'deepseek-chat',
  apiKey: '' // User sets via Settings panel; stored in localStorage
};

// Load user AI settings
function loadAISettings() {
  const k = localStorage.getItem('wf_ai_key') || '';
  const ep = localStorage.getItem('wf_ai_endpoint') || AI_CONFIG.endpoint;
  const mdl = localStorage.getItem('wf_ai_model') || AI_CONFIG.model;
  if (k) AI_CONFIG.apiKey = k;
  if (ep) AI_CONFIG.endpoint = ep;
  if (mdl) AI_CONFIG.model = mdl;
  const ki = document.getElementById('ai-key-input');
  const epi = document.getElementById('ai-endpoint-input');
  const mi = document.getElementById('ai-model-input');
  if (ki) ki.value = k;
  if (epi) epi.value = ep;
  if (mi) mi.value = mdl;
}

async function aiCall(messages) {
  const key = localStorage.getItem('wf_ai_key') || AI_CONFIG.apiKey;
  if (!key) throw new Error('NO_KEY');
  if (!navigator.onLine) throw new Error('OFFLINE');
  const endpoint = localStorage.getItem('wf_ai_endpoint') || AI_CONFIG.endpoint;
  const model = localStorage.getItem('wf_ai_model') || AI_CONFIG.model;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
    body: JSON.stringify({ model, messages, max_tokens: 2000, temperature: 0.7 })
  });
  if (!res.ok) {
    const err = await res.text().catch(() => '');
    throw new Error(`API ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  return data.choices[0].message.content;
}

// ============================================================
// STATE
// ============================================================
const DB_KEY = 'wordforge_docs';
const MAX_VERSIONS = 10;
const MAX_BACKUPS = 5;
const LARGE_MATCH_THRESHOLD = 300;

let currentDoc = null;
let saveTimeout = null;
let versionTimer = null;
let findMatches = [];
let findIndex = -1;
let selectionForFind = null;
let diffVersionData = null;
let ttsActive = false;
let ttsToken = 0;
let ttsPrePlayHtml = null;
const ttsHighlightsSupported = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';
const ttsHighlightSentence = ttsHighlightsSupported ? new Highlight() : null;
const ttsHighlightWord = ttsHighlightsSupported ? new Highlight() : null;
if (ttsHighlightsSupported) {
  CSS.highlights.set('wf-tts-sentence', ttsHighlightSentence);
  CSS.highlights.set('wf-tts-word', ttsHighlightWord);
}
let lastCleanupContent = null;
let currentFontSize = 16;
let calYear, calMonth;
let reminders = [];
let reminderTimer = null;

// ============================================================
// UTILS
// ============================================================
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2); }

function htmlToPlain(html) {
  const div = document.createElement('div');
  div.innerHTML = String(html || '')
    .replace(/<br\s*\/?>(?!\n)/gi, '\n')
    .replace(/<\/p>/gi, '</p>\n')
    .replace(/<\/div>/gi, '</div>\n')
    .replace(/<\/li>/gi, '</li>\n')
    .replace(/<\/h[1-6]>/gi, match => match + '\n');
  return (div.textContent || '').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trimEnd();
}
function textToHtml(text) {
  return escapeHtml(String(text || '')).replace(/\n/g, '<br>');
}
function normalizeDoc(doc) {
  doc = doc || {};
  const now = Date.now();
  const title = doc.title || 'Untitled Document';
  let html = typeof doc.contentHtml === 'string' ? doc.contentHtml : '';
  let text = typeof doc.contentText === 'string' ? doc.contentText : '';
  if (!html && typeof doc.content === 'string') {
    text = doc.content;
    html = textToHtml(doc.content);
  }
  if (!text && html) text = htmlToPlain(html);
  if (!html && text) html = textToHtml(text);
  // Safe merge for nested objects (metadata/study/lock)
  const prevMeta = doc.metadata || {};
  const prevStudy = doc.study || {};
  const prevLock = doc.lock || {};
  return {
    ...doc,
    id: doc.id || uid(),
    title,
    contentHtml: html || '',
    contentText: text || '',
    content: text || '', // legacy compatibility only; do not use as the rich source
    created: doc.created || now,
    modified: doc.modified || now,
    bookmarks: Array.isArray(doc.bookmarks) ? doc.bookmarks : [],
    versions: Array.isArray(doc.versions) ? doc.versions : [],
    snapshots: Array.isArray(doc.snapshots) ? doc.snapshots : [],
    // Document metadata (new in Phase 4 – safe defaults for old docs)
    metadata: {
      subject: prevMeta.subject || '',
      tags: Array.isArray(prevMeta.tags) ? prevMeta.tags : [],
      dueDate: prevMeta.dueDate || '',
      status: prevMeta.status || 'draft',
      priority: prevMeta.priority || 'medium',
      pinned: !!prevMeta.pinned,
      favorite: !!prevMeta.favorite
    },
    // Study / focus session tracking
    study: {
      focusMinutes: prevStudy.focusMinutes || 0,
      pomodoroSessions: prevStudy.pomodoroSessions || 0
    },
    // Simple PIN lock
    lock: {
      enabled: !!prevLock.enabled,
      pinHash: prevLock.pinHash || ''
    }
  };
}
function getDocs() {
  try {
    const raw = JSON.parse(localStorage.getItem(DB_KEY)) || [];
    return raw.map(normalizeDoc);
  } catch {
    return [];
  }
}
function saveDocs(docs) {
  try { localStorage.setItem(DB_KEY, JSON.stringify((docs || []).map(normalizeDoc))); }
  catch (e) {
    if (e && e.name && e.name.includes('Quota')) alert('Storage full! Export your documents now.');
    else console.error('Save error:', e);
  }
}
function getDoc(id) { return getDocs().find(d => d.id === id); }
function upsertDoc(doc) {
  doc = normalizeDoc(doc);
  const docs = getDocs();
  const idx = docs.findIndex(d => d.id === doc.id);
  if (idx >= 0) docs[idx] = doc; else docs.unshift(doc);
  saveDocs(docs);
}
function downloadFile(name, content, mime) {
  const a = document.createElement('a');
  const blob = new Blob([content], { type: mime });
  a.href = URL.createObjectURL(blob);
  a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}
function escapeHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ============================================================
// INFO TOAST — replaces simple alert() for non-critical messages
// ============================================================
let _toastTimer = null;
function showToast(msg, duration = 2800) {
  const t = document.getElementById('info-toast');
  if (!t) { alert(msg); return; }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.classList.remove('show'), duration);
}
function regexEscape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function plainText() { return editor.innerText.replace(/\u00a0/g,' '); }
function setEditorText(text) {
  editor.innerHTML = textToHtml(text);
  updateLineNumbers(); updateStats();
}
function setEditorHtml(html) {
  editor.innerHTML = String(html || '');
  updateLineNumbers(); updateStats();
}
function captureCurrentDocState() {
  return {
    html: editor.innerHTML,
    text: plainText(),
    title: document.getElementById('doc-title').value.trim() || 'Untitled'
  };
}
function showModal(id) {
  document.getElementById(id).classList.add('visible');
  document.getElementById('modal-backdrop').classList.add('visible');
}
function hideModal(id) {
  document.getElementById(id).classList.remove('visible');
  const anyOpen = document.querySelectorAll('.modal-wrap.visible').length > 0;
  if (!anyOpen) document.getElementById('modal-backdrop').classList.remove('visible');
}
function hideAllModals() {
  document.querySelectorAll('.modal-wrap').forEach(m => m.classList.remove('visible'));
  document.getElementById('modal-backdrop').classList.remove('visible');
}
function showSheet(id) {
  document.getElementById(id).classList.add('open');
  document.getElementById('backdrop').classList.add('visible');
}
function hideSheet(id) {
  document.getElementById(id).classList.remove('open');
  document.getElementById('backdrop').classList.remove('visible');
}
function confirm(title, msg, cb) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-msg').textContent = msg;
  document.getElementById('confirm-ok').onclick = () => { hideModal('confirm-modal'); cb(); };
  showModal('confirm-modal');
}
function formatDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' }) + ' ' +
    d.toLocaleTimeString(undefined, { hour:'2-digit', minute:'2-digit' });
}
function safeFilename(title) {
  return (title || 'document').replace(/[^a-zA-Z0-9_\- ]/g, '_').trim() || 'document';
}

// ============================================================
// EDITOR REFS
// ============================================================
const editor = document.getElementById('editor');
const editorScroll = document.getElementById('editor-scroll');
const lineNumbers = document.getElementById('line-numbers');

// ============================================================
// LINE NUMBERS
// ============================================================
let lnUpdatePending = false;
function updateLineNumbers() {
  if (lnUpdatePending) return;
  lnUpdatePending = true;
  requestAnimationFrame(() => {
    lnUpdatePending = false;
    const text = plainText();
    const count = Math.max(text.split('\n').length, 1);
    lineNumbers.scrollTop = editorScroll.scrollTop;
    let html = '';
    for (let i = 1; i <= count; i++) html += `<span>${i}</span>`;
    lineNumbers.innerHTML = html;
  });
}
editorScroll.addEventListener('scroll', () => { lineNumbers.scrollTop = editorScroll.scrollTop; });

// ============================================================
// STATS & FK GRADE
// ============================================================
function countSyllables(word) {
  word = word.toLowerCase().replace(/[^a-z]/g,'');
  if (!word.length) return 0;
  if (word.length <= 3) return 1;
  word = word.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '');
  word = word.replace(/^y/, '');
  const m = word.match(/[aeiouy]{1,2}/g);
  return m ? m.length : 1;
}
function fleschKincaid(text) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length < 5) return null;
  const sentences = Math.max(1, text.split(/[.!?]+/).filter(s => s.trim()).length);
  const syllables = words.reduce((sum, w) => sum + countSyllables(w), 0);
  const grade = 0.39 * (words.length / sentences) + 11.8 * (syllables / words.length) - 15.59;
  return Math.max(0, Math.round(grade * 10) / 10);
}
function computeStats(text) {
  const words = text.trim() ? text.trim().split(/\s+/).filter(Boolean).length : 0;
  const chars = text.length;
  const sentences = text.trim() ? text.split(/[.!?]+/).filter(s => s.trim()).length : 0;
  const lines = text.split('\n').length;
  const paras = text.split(/\n\s*\n/).filter(p => p.trim()).length;
  const readMin = Math.max(1, Math.ceil(words / 200));
  const fk = fleschKincaid(text);
  return { words, chars, sentences, lines, paras, readMin, fk };
}
function updateStats() {
  const text = plainText();
  const s = computeStats(text);
  document.getElementById('stats-pill').textContent = `${s.words.toLocaleString()} words · FK ${s.fk !== null ? s.fk : '–'}`;
  const m1 = { words: s.words, chars: s.chars, sents: s.sentences, lines: s.lines, read: s.readMin };
  Object.keys(m1).forEach(k => {
    const el = document.getElementById(`st-${k}`);
    if (el) el.textContent = k === 'read' ? s.readMin + ' min' : m1[k].toLocaleString();
  });
  const m2 = { words: s.words, chars: s.chars, sents: s.sentences, lines: s.lines, paras: s.paras, read: s.readMin };
  Object.keys(m2).forEach(k => {
    const el = document.getElementById(`st2-${k}`);
    if (el) el.textContent = k === 'read' ? s.readMin + ' min' : m2[k].toLocaleString();
  });
  const fkEl = document.getElementById('st2-fk');
  if (fkEl) fkEl.textContent = s.fk !== null ? `Grade ${s.fk}` : '–';
}
document.getElementById('stats-pill').addEventListener('click', () => { updateStats(); showModal('stats-modal'); });

// ============================================================
// AUTO-SAVE & VERSIONS & BACKUPS
// ============================================================
function autoSave() {
  if (!currentDoc) return;
  const state = captureCurrentDocState();
  currentDoc.contentHtml = state.html;
  currentDoc.contentText = state.text;
  currentDoc.content = state.text; // legacy compatibility only
  currentDoc.modified = Date.now();
  currentDoc.title = state.title;
  upsertDoc(currentDoc);
  saveBackup();
}
function saveVersion() {
  if (!currentDoc) return;
  const state = captureCurrentDocState();
  const docs = getDocs();
  const doc = docs.find(d => d.id === currentDoc.id);
  if (!doc) return;
  if (!doc.versions) doc.versions = [];
  const last = doc.versions[doc.versions.length - 1];
  if (last && last.contentHtml === state.html) return; // avoid duplicate snapshots
  doc.versions.push({
    ts: Date.now(),
    title: state.title,
    contentHtml: state.html,
    contentText: state.text,
    content: state.text, // legacy compatibility
    words: computeStats(state.text || '').words
  });
  if (doc.versions.length > MAX_VERSIONS) doc.versions.shift();
  saveDocs(docs);
}
function saveBackup() {
  if (!currentDoc) return;
  const state = captureCurrentDocState();
  const key = `wf_backups_${currentDoc.id}`;
  let backups = [];
  try { backups = JSON.parse(localStorage.getItem(key)) || []; } catch {}
  const last = backups[backups.length - 1];
  if (last && last.contentHtml === state.html) return;
  backups.push({
    ts: Date.now(),
    title: state.title,
    contentHtml: state.html,
    contentText: state.text,
    content: state.text
  });
  if (backups.length > MAX_BACKUPS) backups.shift();
  try { localStorage.setItem(key, JSON.stringify(backups)); } catch {}
}
function getBackups() {
  if (!currentDoc) return [];
  const key = `wf_backups_${currentDoc.id}`;
  try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; }
}
function startVersionTimer() {
  if (versionTimer) clearInterval(versionTimer);
  versionTimer = setInterval(saveVersion, 5 * 60 * 1000);
}
editor.addEventListener('input', () => {
  updateLineNumbers(); updateStats();
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(autoSave, 500);
  if (findMatches.length > 0) {
    stripFindMarksFromDOM(); findMatches = []; findIndex = -1;
    document.getElementById('match-count').textContent = 'Text changed — search again';
  }
});
document.getElementById('doc-title').addEventListener('input', () => {
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(autoSave, 500);
});
editor.addEventListener('paste', e => {
  e.preventDefault();
  const text = (e.clipboardData || window.clipboardData).getData('text/plain');
  if (!text) return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const lines = text.split('\n');
  const frag = document.createDocumentFragment();
  lines.forEach((line, i) => {
    if (i > 0) frag.appendChild(document.createElement('br'));
    frag.appendChild(document.createTextNode(line));
  });
  range.insertNode(frag); range.collapse(false);
  sel.removeAllRanges(); sel.addRange(range);
  updateLineNumbers(); updateStats();
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(autoSave, 800);
});

// ============================================================
// SAVE BUTTON
// ============================================================
document.getElementById('save-btn').addEventListener('click', () => {
  if (!currentDoc) {
    currentDoc = normalizeDoc({ id: uid(), title: document.getElementById('doc-title').value.trim() || 'Untitled', contentHtml: editor.innerHTML, contentText: plainText(), content: plainText(), created: Date.now(), modified: Date.now(), bookmarks: [], versions: [], snapshots: [] });
  }
  autoSave(); saveVersion();
  const btn = document.getElementById('save-btn');
  btn.innerHTML = '<i class="fa fa-check"></i> Saved';
  setTimeout(() => { btn.innerHTML = '<i class="fa fa-floppy-disk"></i> Save'; }, 1500);
});

// ============================================================
// FORMATTING RIBBON
// ============================================================
function execFmt(cmd, val) {
  editor.focus();
  try { document.execCommand(cmd, false, val || null); } catch(e) {}
}

document.getElementById('rb-format').addEventListener('change', function() {
  const v = this.value;
  editor.focus();
  document.execCommand('formatBlock', false, v === 'p' ? '<p>' : v === 'pre' ? '<pre>' : `<${v}>`);
});
document.getElementById('rb-font').addEventListener('change', function() {
  execFmt('fontName', this.value);
});
document.getElementById('rb-bold').addEventListener('click', () => execFmt('bold'));
document.getElementById('rb-italic').addEventListener('click', () => execFmt('italic'));
document.getElementById('rb-under').addEventListener('click', () => execFmt('underline'));
document.getElementById('rb-strike').addEventListener('click', () => execFmt('strikethrough'));
document.getElementById('rb-ul').addEventListener('click', () => execFmt('insertUnorderedList'));
document.getElementById('rb-ol').addEventListener('click', () => execFmt('insertOrderedList'));
document.getElementById('rb-al').addEventListener('click', () => execFmt('justifyLeft'));
document.getElementById('rb-ac').addEventListener('click', () => execFmt('justifyCenter'));
document.getElementById('rb-ar').addEventListener('click', () => execFmt('justifyRight'));
document.getElementById('rb-aj').addEventListener('click', () => execFmt('justifyFull'));
document.getElementById('rb-undo').addEventListener('click', () => execFmt('undo'));
document.getElementById('rb-redo').addEventListener('click', () => execFmt('redo'));

// Font size controls
document.getElementById('rb-dec').addEventListener('click', () => {
  currentFontSize = Math.max(8, currentFontSize - 2);
  document.getElementById('font-size-val').textContent = currentFontSize;
  editor.style.fontSize = currentFontSize + 'px';
});
document.getElementById('rb-inc').addEventListener('click', () => {
  currentFontSize = Math.min(72, currentFontSize + 2);
  document.getElementById('font-size-val').textContent = currentFontSize;
  editor.style.fontSize = currentFontSize + 'px';
});

// Color picker
const colorInput = document.getElementById('color-input');
const hlInput = document.getElementById('highlight-input');
document.getElementById('rb-color-btn').addEventListener('click', () => colorInput.click());
colorInput.addEventListener('input', function() {
  document.getElementById('color-swatch').style.background = this.value;
  execFmt('foreColor', this.value);
});
document.getElementById('rb-hl-btn').addEventListener('click', () => hlInput.click());
hlInput.addEventListener('input', function() {
  document.getElementById('hl-swatch').style.background = this.value;
  execFmt('hiliteColor', this.value);
});

// ============================================================
// TABLE INSERT (grid picker)
// ============================================================
(function() {
  const picker = document.getElementById('table-picker');
  const grid = document.getElementById('tbl-grid');
  const label = document.getElementById('tbl-size-label');
  let selR = 0, selC = 0;

  // Build 8x8 grid
  for (let r = 1; r <= 8; r++) {
    for (let c = 1; c <= 8; c++) {
      const cell = document.createElement('div');
      cell.className = 'tbl-cell';
      cell.dataset.r = r; cell.dataset.c = c;
      grid.appendChild(cell);
    }
  }

  function updateGrid(rows, cols) {
    selR = rows; selC = cols;
    grid.querySelectorAll('.tbl-cell').forEach(cell => {
      const r = parseInt(cell.dataset.r), c = parseInt(cell.dataset.c);
      cell.classList.toggle('sel', r <= rows && c <= cols);
    });
    label.textContent = rows > 0 && cols > 0 ? `${rows} × ${cols} table` : '0 × 0';
  }

  grid.addEventListener('mousemove', e => {
    const cell = e.target.closest('.tbl-cell');
    if (cell) updateGrid(parseInt(cell.dataset.r), parseInt(cell.dataset.c));
  });
  grid.addEventListener('mouseleave', () => updateGrid(0, 0));
  grid.addEventListener('click', e => {
    const cell = e.target.closest('.tbl-cell');
    if (!cell || !selR || !selC) return;
    picker.classList.remove('visible');
    insertTable(selR, selC);
  });

  document.getElementById('rb-table').addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    picker.style.left = rect.left + 'px';
    picker.style.top = (rect.bottom + 4) + 'px';
    picker.classList.toggle('visible');
  });

  document.addEventListener('click', e => {
    if (!picker.contains(e.target) && e.target !== document.getElementById('rb-table')) {
      picker.classList.remove('visible');
    }
  });
})();

function insertTable(rows, cols) {
  editor.focus();
  let html = '<table class="wf-table"><tbody>';
  for (let r = 0; r < rows; r++) {
    html += '<tr>';
    for (let c = 0; c < cols; c++) {
      html += `<td contenteditable="true"><br></td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table><br>';
  document.execCommand('insertHTML', false, html);
}

// ============================================================
// DOCUMENT MANAGEMENT
// ============================================================
function renderDocList() {
  const docs = getDocs();
  const list = document.getElementById('open-list');
  if (!docs.length) { list.innerHTML = '<div class="empty-state">No saved documents yet</div>'; return; }
  const now = Date.now();
  const todayStr = new Date().toISOString().slice(0,10);
  // Sort: pinned first, then by modified
  const sorted = [...docs].sort((a,b) => {
    const ap = a.metadata?.pinned ? 1 : 0;
    const bp = b.metadata?.pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return (b.modified || 0) - (a.modified || 0);
  });
  list.innerHTML = sorted.map(d => {
    const stats = computeStats(d.contentText || d.content || '');
    // Build metadata badges
    let badges = '';
    if (d.metadata?.pinned) badges += `<span class="doc-pinned" title="Pinned">📌</span>`;
    if (d.lock?.enabled) badges += `<span class="doc-locked" title="Locked">🔒</span>`;
    if (d.metadata?.dueDate) {
      const dd = d.metadata.dueDate;
      let cls = 'due-soon', lbl = `Due ${dd}`;
      if (dd < todayStr) { cls = 'due-over'; lbl = `⚠ Overdue ${dd}`; }
      else if (dd === todayStr) { cls = 'due-today'; lbl = `Due Today`; }
      badges += `<span class="doc-due-badge ${cls}">${lbl}</span>`;
    }
    if (d.metadata?.subject) badges += `<span class="doc-subject-tag">${escapeHtml(d.metadata.subject)}</span>`;
    return `
    <div class="doc-item" data-id="${d.id}">
      <div class="doc-item-info">
        <div class="doc-item-title">${escapeHtml(d.title)}</div>
        <div class="doc-item-meta">${formatDate(d.modified)} · ${stats.words} words · ${stats.readMin} min read</div>
        ${badges ? `<div class="doc-meta-badges">${badges}</div>` : ''}
        ${!d.lock?.enabled ? `<div class="doc-item-preview">${escapeHtml((d.contentText || d.content || '').replace(/\n/g,' ').slice(0, 80))}…</div>` : ''}
      </div>
      <div class="doc-item-actions">
        <button class="btn btn-sm btn-secondary load-doc-btn" data-id="${d.id}">Open</button>
        <button class="btn btn-sm btn-secondary rename-doc-btn" data-id="${d.id}" title="Rename">✏</button>
        <button class="btn btn-sm btn-danger del-doc-btn" data-id="${d.id}" title="Delete"><i class="fa fa-trash"></i></button>
      </div>
    </div>`;
  }).join('');
}

document.getElementById('open-list').addEventListener('click', e => {
  const load = e.target.closest('.load-doc-btn');
  const del = e.target.closest('.del-doc-btn');
  const rename = e.target.closest('.rename-doc-btn');
  if (load) { const doc = getDoc(load.dataset.id); if (doc) loadDoc(doc); hideModal('open-modal'); }
  if (del) {
    const id = del.dataset.id;
    confirm('Delete Document', 'This cannot be undone.', () => {
      saveDocs(getDocs().filter(d => d.id !== id));
      renderDocList();
    });
  }
  if (rename) {
    const doc = getDoc(rename.dataset.id);
    if (!doc) return;
    const newTitle = window.prompt('New title:', doc.title);
    if (!newTitle) return;
    doc.title = newTitle.trim() || doc.title;
    upsertDoc(doc);
    if (currentDoc && currentDoc.id === doc.id) {
      currentDoc.title = doc.title;
      document.getElementById('doc-title').value = doc.title;
    }
    renderDocList();
  }
});
document.getElementById('docs-btn').addEventListener('click', () => { renderDocList(); showModal('open-modal'); });
document.getElementById('modal-new-doc-btn').addEventListener('click', () => {
  hideModal('open-modal');
  createNewDoc();
});
function createNewDoc() {
  autoSave();
  currentDoc = normalizeDoc({ id: uid(), title: 'Untitled Document', contentHtml: '', contentText: '', content: '', created: Date.now(), modified: Date.now(), bookmarks: [], versions: [], snapshots: [] });
  document.getElementById('doc-title').value = currentDoc.title;
  setEditorText('');
  startVersionTimer();
}
function loadDoc(doc) {
  autoSave();
  const normalized = normalizeDoc(doc);
  // If locked, prompt for PIN before loading
  if (normalized.lock?.enabled && normalized.lock?.pinHash) {
    pendingLoadDoc = normalized;
    showPinUnlock(normalized);
    return;
  }
  _doLoadDoc(normalized);
}
function _doLoadDoc(normalized) {
  currentDoc = normalized;
  document.getElementById('doc-title').value = currentDoc.title;
  setEditorHtml(currentDoc.contentHtml || textToHtml(currentDoc.contentText || currentDoc.content || ''));
  currentFontSize = 16;
  editor.style.fontSize = '16px';
  document.getElementById('font-size-val').textContent = '16';
  startVersionTimer();
}

// ============================================================
// NEW DOC / OPEN
// ============================================================
document.getElementById('new-doc-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  confirm('New Document', 'Create a new document? Save your current work first.', createNewDoc);
});

// ============================================================
// EXPORT
// ============================================================
document.getElementById('export-btn').addEventListener('click', () => { hideSheet('menu-sheet'); showModal('export-modal'); });

function getDocTitle() { return document.getElementById('doc-title').value || 'document'; }

document.getElementById('exp-txt').addEventListener('click', () => {
  downloadFile(safeFilename(getDocTitle()) + '.txt', plainText(), 'text/plain');
  hideModal('export-modal');
});
document.getElementById('exp-md').addEventListener('click', () => {
  downloadFile(safeFilename(getDocTitle()) + '.md', `# ${getDocTitle()}\n\n${plainText()}`, 'text/plain');
  hideModal('export-modal');
});
document.getElementById('exp-html').addEventListener('click', () => {
  const t = getDocTitle();
  const content = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escapeHtml(t)}</title><style>body{font-family:Georgia,serif;max-width:800px;margin:40px auto;padding:0 20px;line-height:1.75;}h1,h2,h3{font-family:inherit;}</style></head><body><h1>${escapeHtml(t)}</h1>${editor.innerHTML}</body></html>`;
  downloadFile(safeFilename(t) + '.html', content, 'text/html');
  hideModal('export-modal');
});
document.getElementById('exp-docx').addEventListener('click', () => {
  const t = getDocTitle();
  const content = `<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'><head><meta charset='UTF-8'><title>${escapeHtml(t)}</title><!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>90</w:Zoom></w:WordDocument></xml><![endif]--><style>body{font-family:Georgia,serif;font-size:12pt;line-height:1.5;}h1,h2,h3{font-family:Georgia,serif;}</style></head><body><h1>${escapeHtml(t)}</h1>${editor.innerHTML}</body></html>`;
  downloadFile(safeFilename(t) + '.doc', '\ufeff' + content, 'application/msword');
  hideModal('export-modal');
});
document.getElementById('exp-csv').addEventListener('click', () => {
  const lines = plainText().split('\n');
  const csv = lines.map(l => `"${l.replace(/"/g, '""')}"`).join('\n');
  downloadFile(safeFilename(getDocTitle()) + '.csv', csv, 'text/csv');
  hideModal('export-modal');
});
document.getElementById('exp-json').addEventListener('click', () => {
  downloadFile(safeFilename(getDocTitle()) + '.json', JSON.stringify(normalizeDoc({ ...(currentDoc || {}), title: getDocTitle(), contentHtml: editor.innerHTML, contentText: plainText(), content: plainText() }), null, 2), 'application/json');
  hideModal('export-modal');
});

// ============================================================
// IMPORT
// ============================================================
document.getElementById('import-btn').addEventListener('click', () => { hideSheet('menu-sheet'); document.getElementById('import-file').click(); });
document.getElementById('import-file').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return; e.target.value = '';
  if (file.name.endsWith('.zip')) {
    try {
      const zip = await JSZip.loadAsync(file);
      const names = Object.keys(zip.files).filter(n => /\.(txt|md|html)$/i.test(n));
      if (!names.length) { showToast('No text files found in ZIP.'); return; }
      const imported = await zip.files[names[0]].async('string');
      if (/\.html$/i.test(names[0])) setEditorHtml(imported);
      else setEditorText(imported);
      document.getElementById('doc-title').value = names[0].replace(/\.\w+$/, '');
      autoSave();
    } catch { showToast('Could not open ZIP. File may be invalid.'); }
    return;
  }
  const reader = new FileReader();
  reader.onload = ev => {
    const imported = ev.target.result;
    if (/\.json$/i.test(file.name)) {
      try {
        const obj = normalizeDoc(JSON.parse(imported));
        document.getElementById('doc-title').value = obj.title || file.name.replace(/\.\w+$/, '');
        setEditorHtml(obj.contentHtml || textToHtml(obj.contentText || obj.content || ''));
        autoSave();
        return;
      } catch {}
    }
    if (/\.html$/i.test(file.name)) setEditorHtml(imported);
    else setEditorText(imported);
    document.getElementById('doc-title').value = file.name.replace(/\.\w+$/, '');
    autoSave();
  };
  reader.readAsText(file);
});

// ============================================================
// ZIP EXPORTS
// ============================================================
document.getElementById('zip-export-btn').addEventListener('click', async () => {
  hideSheet('menu-sheet');
  const title = getDocTitle();
  const zip = new JSZip();
  zip.file(`${safeFilename(title)}.txt`, plainText());
  const blob = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${safeFilename(title)}.zip`;
  a.click(); URL.revokeObjectURL(a.href);
});
document.getElementById('export-all-zip-btn').addEventListener('click', async () => {
  hideSheet('menu-sheet');
  const docs = getDocs();
  if (!docs.length) { showToast('No saved documents to export.'); return; }
  confirm('Export All ZIP', `Export all ${docs.length} document(s)?`, async () => {
    const zip = new JSZip();
    const used = {};
    docs.forEach(doc => {
      let base = safeFilename(doc.title);
      if (used[base]) { used[base]++; base += `_${used[base]}`; } else used[base] = 1;
      zip.file(`${base}.txt`, doc.contentText || doc.content || htmlToPlain(doc.contentHtml || ''));
    });
    const blob = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'wordforge_all.zip';
    a.click(); URL.revokeObjectURL(a.href);
  });
});

// ============================================================
// VERSIONS & BACKUPS
// ============================================================
document.getElementById('versions-btn').addEventListener('click', () => { hideSheet('menu-sheet'); renderVersions(); showModal('versions-modal'); });
function renderVersions() {
  const doc = currentDoc ? getDoc(currentDoc.id) : null;
  const list = document.getElementById('versions-list');
  const versions = doc?.versions || [];
  if (!versions.length) { list.innerHTML = '<div class="empty-state">No versions yet (auto-saves every 5 min)</div>'; return; }
  list.innerHTML = versions.slice().reverse().map((v, i) => `
    <div class="ver-item">
      <div class="ver-meta">${formatDate(v.ts)}<small>${v.words} words</small></div>
      <button class="btn btn-sm btn-secondary compare-ver-btn" data-idx="${versions.length-1-i}">Diff</button>
      <button class="btn btn-sm btn-danger restore-ver-btn" data-idx="${versions.length-1-i}">Restore</button>
    </div>`).join('');
}
document.getElementById('versions-list').addEventListener('click', e => {
  const cmp = e.target.closest('.compare-ver-btn');
  const rst = e.target.closest('.restore-ver-btn');
  const doc = currentDoc ? getDoc(currentDoc.id) : null; if (!doc) return;
  if (cmp) { diffVersionData = doc.versions[parseInt(cmp.dataset.idx)]; renderDiff(diffVersionData.contentText || diffVersionData.content || htmlToPlain(diffVersionData.contentHtml || ''), plainText()); hideModal('versions-modal'); showModal('diff-modal'); }
  if (rst) { const v = doc.versions[parseInt(rst.dataset.idx)]; confirm('Restore', `Restore version from ${formatDate(v.ts)}?`, () => { setEditorHtml(v.contentHtml || textToHtml(v.contentText || v.content || '')); autoSave(); hideModal('versions-modal'); }); }
});
document.getElementById('restore-version-btn').addEventListener('click', () => {
  if (!diffVersionData) return;
  confirm('Restore', 'Restore this version?', () => { setEditorHtml(diffVersionData.contentHtml || textToHtml(diffVersionData.contentText || diffVersionData.content || '')); autoSave(); diffVersionData = null; hideModal('diff-modal'); });
});
function diffLines(a, b) {
  const la = a.split('\n'), lb = b.split('\n'), result = [];
  let ia = 0, ib = 0;
  while (ia < la.length || ib < lb.length) {
    if (ia < la.length && ib < lb.length && la[ia] === lb[ib]) { result.push({ type:'same', text: la[ia] }); ia++; ib++; }
    else if (ib < lb.length && (ia >= la.length || !la.slice(ia).includes(lb[ib]))) { result.push({ type:'add', text: lb[ib] }); ib++; }
    else { result.push({ type:'del', text: la[ia] }); ia++; }
  }
  return result;
}
function renderDiff(oldC, newC) {
  const diff = diffLines(oldC, newC);
  const L = diff.filter(d => d.type !== 'add'), R = diff.filter(d => d.type !== 'del');
  document.getElementById('diff-body').innerHTML = `<div class="diff-cols">
    <div class="diff-col"><h4>Version</h4>${L.map(d => `<div class="diff-line ${d.type==='del'?'diff-del':''}">${escapeHtml(d.text)||'&nbsp;'}</div>`).join('')}</div>
    <div class="diff-col"><h4>Current</h4>${R.map(d => `<div class="diff-line ${d.type==='add'?'diff-add':''}">${escapeHtml(d.text)||'&nbsp;'}</div>`).join('')}</div>
  </div>`;
}

// Backups
document.getElementById('backups-btn').addEventListener('click', () => { hideSheet('menu-sheet'); renderBackups(); showModal('backups-modal'); });
function renderBackups() {
  const backups = getBackups();
  const list = document.getElementById('backups-list');
  if (!backups.length) { list.innerHTML = '<div class="empty-state">No backups yet (saved with each auto-save)</div>'; return; }
  list.innerHTML = backups.slice().reverse().map((b, i) => `
    <div class="backup-item">
      <div class="backup-meta">${formatDate(b.ts)}<small>${computeStats(b.contentText || b.content || htmlToPlain(b.contentHtml || '')).words} words</small></div>
      <button class="btn btn-sm btn-secondary revert-backup-btn" data-idx="${backups.length-1-i}">Revert</button>
    </div>`).join('');
}
document.getElementById('backups-list').addEventListener('click', e => {
  const btn = e.target.closest('.revert-backup-btn');
  if (!btn) return;
  const backups = getBackups();
  const b = backups[parseInt(btn.dataset.idx)];
  if (!b) return;
  confirm('Revert', `Revert to backup from ${formatDate(b.ts)}?`, () => { setEditorHtml(b.contentHtml || textToHtml(b.contentText || b.content || '')); autoSave(); hideModal('backups-modal'); });
});

// ============================================================
// BOOKMARKS
// ============================================================
document.getElementById('add-bm-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  const name = window.prompt('Bookmark name:', 'Bookmark');
  if (!name) return;
  if (!currentDoc) { showToast('Save the document first before adding a bookmark.'); return; }
  const sel = window.getSelection();
  let offset = 0;
  if (sel && sel.rangeCount) {
    const pre = document.createRange();
    pre.selectNodeContents(editor);
    pre.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
    offset = pre.toString().length;
  }
  if (!currentDoc.bookmarks) currentDoc.bookmarks = [];
  currentDoc.bookmarks.push({ id: uid(), name, ts: Date.now(), offset });
  upsertDoc(currentDoc); autoSave();
  showToast(`Bookmark "${name}" added.`);
});
document.getElementById('bookmarks-btn').addEventListener('click', () => { hideSheet('menu-sheet'); renderBookmarks(); showModal('bookmarks-modal'); });
function renderBookmarks() {
  const bms = currentDoc?.bookmarks || [];
  const list = document.getElementById('bookmarks-list');
  if (!bms.length) { list.innerHTML = '<div class="empty-state">No bookmarks yet</div>'; return; }
  list.innerHTML = bms.map((bm, i) => `
    <div class="bm-item" data-idx="${i}">
      <span class="bm-item-name">🔖 ${escapeHtml(bm.name)}</span>
      <span style="font-size:11px;color:var(--text-muted)">${formatDate(bm.ts)}</span>
      <button class="btn btn-sm btn-secondary tts-from-bm-btn" data-offset="${bm.offset}">TTS</button>
      <button class="btn btn-sm btn-danger del-bm-btn" data-idx="${i}"><i class="fa fa-trash"></i></button>
    </div>`).join('');
}
document.getElementById('bookmarks-list').addEventListener('click', e => {
  const del = e.target.closest('.del-bm-btn');
  const tts = e.target.closest('.tts-from-bm-btn');
  const item = e.target.closest('.bm-item');
  if (del) { currentDoc.bookmarks.splice(parseInt(del.dataset.idx), 1); upsertDoc(currentDoc); renderBookmarks(); return; }
  if (tts) { hideModal('bookmarks-modal'); startTTS(parseInt(tts.dataset.offset)); return; }
  if (item) { const bm = currentDoc?.bookmarks?.[parseInt(item.dataset.idx)]; if (bm) scrollToOffset(bm.offset); }
});
function scrollToOffset(offset) {
  const text = plainText();
  const linesBefore = text.slice(0, offset).split('\n').length;
  const lh = parseFloat(getComputedStyle(editor).lineHeight) || 28;
  editorScroll.scrollTo({ top: Math.max(0, (linesBefore-1)*lh - editorScroll.clientHeight/3), behavior:'smooth' });
}

// ============================================================
// GLOBAL SEARCH
// ============================================================
document.getElementById('gsearch-btn').addEventListener('click', () => { hideSheet('menu-sheet'); showModal('gsearch-modal'); document.getElementById('gsearch-input').focus(); });
document.getElementById('gsearch-do-btn').addEventListener('click', doGlobalSearch);
document.getElementById('gsearch-input').addEventListener('keydown', e => { if (e.key==='Enter') doGlobalSearch(); });
function doGlobalSearch() {
  const q = document.getElementById('gsearch-input').value.trim();
  const results = document.getElementById('gsearch-results');
  if (!q) { results.innerHTML = ''; return; }
  const docs = getDocs();
  const re = new RegExp(regexEscape(q), 'gi');
  let html = '';
  docs.forEach(doc => {
    const lines = (doc.contentText || doc.content || htmlToPlain(doc.contentHtml || '')).split('\n');
    const hits = lines.reduce((a, l, i) => { if (l.toLowerCase().includes(q.toLowerCase())) a.push({ line:i+1, text:l, docId:doc.id }); return a; }, []);
    if (!hits.length && !doc.title.toLowerCase().includes(q.toLowerCase())) return;
    html += `<div class="gsearch-group"><div class="gsearch-group-title">${escapeHtml(doc.title)}</div>
      ${hits.map(h => `<div class="gsearch-line" data-docid="${h.docId}" data-line="${h.line}"><span style="color:var(--text-muted)">L${h.line}:</span> ${escapeHtml(h.text).replace(re, m => `<mark>${escapeHtml(m)}</mark>`)}</div>`).join('')}
    </div>`;
  });
  results.innerHTML = html || '<div class="empty-state">No results found</div>';
}
document.getElementById('gsearch-results').addEventListener('click', e => {
  const line = e.target.closest('.gsearch-line');
  if (!line) return;
  const doc = getDoc(line.dataset.docid);
  if (doc) { loadDoc(doc); hideModal('gsearch-modal'); setTimeout(() => { const lh = parseFloat(getComputedStyle(editor).lineHeight)||28; editorScroll.scrollTop = Math.max(0, (parseInt(line.dataset.line)-1)*lh - editorScroll.clientHeight/3); }, 100); }
});

// ============================================================
// TEMPLATES
// ============================================================
const TEMPLATES = [
  { id:'blank', icon:'fa-file', label:'Blank', title:'Untitled', content:'' },
  { id:'report', icon:'fa-file-lines', label:'Report', title:'Report', content:'# Report Title\n\n## Executive Summary\n\nBrief summary.\n\n## Introduction\n\nBackground and context.\n\n## Findings\n\n### Section 1\n\nContent here.\n\n## Conclusion\n\nKey takeaways.\n' },
  { id:'meeting', icon:'fa-people-group', label:'Meeting Notes', title:'Meeting Notes', content:`# Meeting Notes\n\nDate: ${new Date().toLocaleDateString()}\nAttendees: \n\n## Agenda\n\n1. Item one\n\n## Discussion\n\n## Action Items\n\n- [ ] Task — Owner — Due Date\n\n## Next Meeting\n\n` },
  { id:'letter', icon:'fa-envelope', label:'Letter', title:'Letter', content:'Date: \n\nDear [Name],\n\n[Opening paragraph]\n\n[Body paragraph]\n\n[Closing paragraph]\n\nSincerely,\n[Your Name]\n' },
  { id:'journal', icon:'fa-book', label:'Journal', title:'Journal Entry', content:`# Journal Entry\n\nDate: ${new Date().toLocaleDateString()}\n\n## Today\n\n\n## Thoughts\n\n\n## Tomorrow\n\n` },
  { id:'urdu', icon:'fa-language', label:'Urdu', title:'اردو', content:'بسم اللہ الرحمن الرحیم\n\n' }
];
document.getElementById('templates-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  document.getElementById('tmpl-grid').innerHTML = TEMPLATES.map(t => `<div class="tmpl-card" data-id="${t.id}"><i class="fa ${t.icon}"></i><span>${t.label}</span></div>`).join('');
  showModal('templates-modal');
});
document.getElementById('tmpl-grid').addEventListener('click', e => {
  const card = e.target.closest('.tmpl-card'); if (!card) return;
  const t = TEMPLATES.find(t => t.id === card.dataset.id); if (!t) return;
  confirm('Use Template', `Replace current content with "${t.label}" template?`, () => {
    document.getElementById('doc-title').value = t.title;
    setEditorText(t.content);
    editor.dir = t.id === 'urdu' ? 'rtl' : 'ltr';
    hideModal('templates-modal'); autoSave();
  });
});

// ============================================================
// CLEANUP TOOLS
// ============================================================
document.getElementById('cleanup-btn').addEventListener('click', () => { hideSheet('menu-sheet'); showModal('cleanup-modal'); });
function applyCleanup(fn, title, msg) {
  const text = plainText();
  const newText = fn(text);
  if (newText === text) { alert('No changes needed.'); return; }
  confirm(title, msg, () => {
    lastCleanupContent = text;
    document.getElementById('cu-undo-meta').textContent = `Last: ${title}`;
    document.getElementById('cu-undo').disabled = false;
    setEditorText(newText); autoSave();
  });
}
document.getElementById('cu-trim').addEventListener('click', () => applyCleanup(t => t.split('\n').map(l => l.trim()).join('\n'), 'Trim Spaces', 'Remove leading/trailing spaces?'));
document.getElementById('cu-collapse').addEventListener('click', () => applyCleanup(t => t.replace(/\n{3,}/g,'\n\n'), 'Collapse Blank Lines', 'Reduce multiple blank lines to one?'));
document.getElementById('cu-dedup').addEventListener('click', () => applyCleanup(t => { const s = new Set(); return t.split('\n').filter(l => { if(s.has(l)) return false; s.add(l); return true; }).join('\n'); }, 'Remove Duplicates', 'Remove duplicate lines?'));
document.getElementById('cu-rmempty').addEventListener('click', () => applyCleanup(t => t.split('\n').filter(l => l.trim()).join('\n'), 'Remove Empty Lines', 'Remove all empty lines?'));
document.getElementById('cu-spaces').addEventListener('click', () => applyCleanup(t => t.replace(/ {2,}/g,' '), 'Collapse Spaces', 'Collapse multiple spaces?'));
document.getElementById('cu-norm').addEventListener('click', () => applyCleanup(t => t.replace(/\r\n/g,'\n').replace(/\r/g,'\n'), 'Normalize Endings', 'Normalize line endings to LF?'));
document.getElementById('cu-rm-contains').addEventListener('click', () => { const q = document.getElementById('cu-contains-txt').value; if (!q) { alert('Enter text.'); return; } applyCleanup(t => t.split('\n').filter(l => !l.includes(q)).join('\n'), 'Remove Lines', `Remove lines containing "${q}"?`); });
document.getElementById('cu-keep-contains').addEventListener('click', () => { const q = document.getElementById('cu-keep-txt').value; if (!q) { alert('Enter text.'); return; } applyCleanup(t => t.split('\n').filter(l => l.includes(q)).join('\n'), 'Keep Lines', `Keep only lines containing "${q}"?`); });
document.getElementById('cu-undo').addEventListener('click', () => {
  if (lastCleanupContent === null) return;
  confirm('Undo Cleanup', 'Restore before last cleanup?', () => {
    setEditorText(lastCleanupContent); autoSave();
    lastCleanupContent = null;
    document.getElementById('cu-undo-meta').textContent = 'No cleanup performed yet';
    document.getElementById('cu-undo').disabled = true;
  });
});

// ============================================================
// FIND & REPLACE
// ============================================================
function stripFindMarksFromDOM() {
  editor.querySelectorAll('mark.find-highlight, mark.find-current-highlight').forEach(mark => {
    mark.parentNode.replaceChild(document.createTextNode(mark.textContent), mark);
  });
  editor.normalize();
}
function clearFindHighlights() { stripFindMarksFromDOM(); }
function setFindPanelVisible(v) {
  const panel = document.getElementById('find-panel');
  const btn1 = document.getElementById('find-toggle-btn');
  const btn2 = document.getElementById('top-find-btn');
  if (v) { panel.classList.add('visible'); btn1.classList.add('active'); btn2.classList.add('active'); document.getElementById('find-input').focus(); }
  else { panel.classList.remove('visible'); btn1.classList.remove('active'); btn2.classList.remove('active'); clearFindHighlights(); findMatches = []; findIndex = -1; selectionForFind = null; document.getElementById('find-in-sel').checked = false; document.getElementById('match-count').textContent = 'No search'; }
}
document.getElementById('find-toggle-btn').addEventListener('click', () => setFindPanelVisible(!document.getElementById('find-panel').classList.contains('visible')));
document.getElementById('top-find-btn').addEventListener('click', () => setFindPanelVisible(!document.getElementById('find-panel').classList.contains('visible')));
document.getElementById('find-close').addEventListener('click', () => setFindPanelVisible(false));

function buildFindRegex() {
  let pattern = document.getElementById('find-input').value;
  if (!pattern) return null;
  const useRegex = document.getElementById('find-regex').checked;
  const caseSens = document.getElementById('find-case').checked;
  const wholeWord = document.getElementById('find-word').checked;
  if (!useRegex) pattern = regexEscape(pattern);
  if (wholeWord) pattern = `\\b${pattern}\\b`;
  try { return new RegExp(pattern, (caseSens?'':'i')+'gs'); } catch { return null; }
}
document.getElementById('find-in-sel').addEventListener('change', function() {
  if (this.checked) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) { this.checked = false; document.getElementById('match-count').textContent = 'Select text first.'; return; }
    const range = sel.getRangeAt(0);
    const pre = document.createRange();
    pre.selectNodeContents(editor); pre.setEnd(range.startContainer, range.startOffset);
    const start = pre.toString().length;
    const selectedText = sel.toString();
    selectionForFind = { start, end: start + selectedText.length, text: selectedText };
  } else { selectionForFind = null; }
  triggerSearch();
});
function findAllMatches() {
  const re = buildFindRegex();
  const inSel = document.getElementById('find-in-sel').checked;
  if (!re) { findMatches = []; findIndex = -1; document.getElementById('match-count').textContent = 'No search'; return; }
  if (inSel && !selectionForFind) { findMatches = []; findIndex = -1; document.getElementById('match-count').textContent = 'Select text first.'; return; }
  const text = plainText();
  const searchText = inSel ? selectionForFind.text : text;
  const offset = inSel ? selectionForFind.start : 0;
  findMatches = []; let m; re.lastIndex = 0;
  while ((m = re.exec(searchText)) !== null) {
    findMatches.push({ start: m.index+offset, end: m.index+m[0].length+offset, text: m[0] });
    if (m[0].length === 0) re.lastIndex++;
  }
  const cnt = findMatches.length;
  const suffix = inSel ? ' in selection' : '';
  const large = cnt > LARGE_MATCH_THRESHOLD ? ' (showing current only)' : '';
  if (cnt === 0) document.getElementById('match-count').textContent = `No matches${suffix}`;
  else if (findIndex >= 0) document.getElementById('match-count').textContent = `${findIndex+1} of ${cnt}${suffix}${large}`;
  else document.getElementById('match-count').textContent = `${cnt} match${cnt>1?'es':''}${suffix}${large}`;
}
function highlightMatches() {
  const text = plainText();
  if (!findMatches.length) { clearFindHighlights(); return; }
  if (findMatches.length > LARGE_MATCH_THRESHOLD) {
    if (findIndex < 0 || findIndex >= findMatches.length) { clearFindHighlights(); return; }
    const m = findMatches[findIndex];
    editor.innerHTML = escapeHtml(text.slice(0, m.start)).replace(/\n/g,'<br>') + `<mark class="find-current-highlight">${escapeHtml(m.text)}</mark>` + escapeHtml(text.slice(m.end)).replace(/\n/g,'<br>');
    return;
  }
  let html = ''; let last = 0;
  findMatches.forEach((m, i) => {
    html += escapeHtml(text.slice(last, m.start)).replace(/\n/g,'<br>');
    html += `<mark class="${i===findIndex?'find-current-highlight':'find-highlight'}">${escapeHtml(m.text)}</mark>`;
    last = m.end;
  });
  html += escapeHtml(text.slice(last)).replace(/\n/g,'<br>');
  editor.innerHTML = html;
}
function scrollToMatch(idx) {
  const marks = editor.querySelectorAll('mark');
  if (marks[idx]) marks[idx].scrollIntoView({ behavior:'smooth', block:'center' });
  else if (findMatches[idx]) scrollToOffset(findMatches[idx].start);
}
function triggerSearch() {
  findAllMatches();
  if (findMatches.length) {
    if (findIndex < 0) findIndex = 0;
    findIndex = Math.min(findIndex, findMatches.length-1);
    findAllMatches(); highlightMatches(); scrollToMatch(findIndex);
  } else { findIndex = -1; clearFindHighlights(); }
}
document.getElementById('find-input').addEventListener('input', () => { findIndex = -1; triggerSearch(); });
['find-case','find-word','find-regex'].forEach(id => {
  document.getElementById(id).addEventListener('change', () => { if (document.getElementById('find-input').value) triggerSearch(); });
});
document.getElementById('find-next-btn').addEventListener('click', () => {
  if (!findMatches.length) { findAllMatches(); if (!findMatches.length) return; }
  findIndex = (findIndex+1) % findMatches.length; findAllMatches(); highlightMatches(); scrollToMatch(findIndex);
});
document.getElementById('find-prev-btn').addEventListener('click', () => {
  if (!findMatches.length) { findAllMatches(); if (!findMatches.length) return; }
  findIndex = (findIndex-1+findMatches.length) % findMatches.length; findAllMatches(); highlightMatches(); scrollToMatch(findIndex);
});
document.getElementById('replace-btn').addEventListener('click', () => {
  if (!findMatches.length) { findAllMatches(); if (!findMatches.length) return; }
  if (findIndex < 0) findIndex = 0;
  const m = findMatches[findIndex];
  const text = plainText();
  const rep = document.getElementById('replace-input').value;
  const newText = text.slice(0, m.start) + rep + text.slice(m.end);
  setEditorText(newText);
  if (selectionForFind) { const delta = rep.length - m.text.length; if (m.end <= selectionForFind.end) selectionForFind.end += delta; selectionForFind.text = newText.slice(selectionForFind.start, selectionForFind.end); }
  autoSave(); findAllMatches();
  if (findMatches.length) { findIndex = Math.min(findIndex, findMatches.length-1); highlightMatches(); scrollToMatch(findIndex); }
});
document.getElementById('replace-all-btn').addEventListener('click', () => {
  findAllMatches(); if (!findMatches.length) return;
  const count = findMatches.length;
  confirm('Replace All', `Replace ${count} match${count>1?'es':''}?`, () => {
    const re = buildFindRegex(); if (!re) return;
    const text = plainText(); const rep = document.getElementById('replace-input').value;
    let newText;
    if (document.getElementById('find-in-sel').checked && selectionForFind) {
      const selText = selectionForFind.text.replace(re, rep);
      newText = text.slice(0, selectionForFind.start) + selText + text.slice(selectionForFind.end);
      selectionForFind = { ...selectionForFind, text: selText, end: selectionForFind.start + selText.length };
    } else { newText = text.replace(re, rep); }
    setEditorText(newText); autoSave(); findMatches = []; findIndex = -1;
    document.getElementById('match-count').textContent = `Replaced ${count}`;
  });
});
document.getElementById('del-match-btn').addEventListener('click', () => {
  if (!findMatches.length) return; if (findIndex < 0) findIndex = 0;
  const m = findMatches[findIndex]; const text = plainText();
  const newText = text.slice(0, m.start) + text.slice(m.end);
  setEditorText(newText);
  if (selectionForFind) { const delta = -m.text.length; if (m.end <= selectionForFind.end) selectionForFind.end += delta; selectionForFind.text = newText.slice(selectionForFind.start, selectionForFind.end); }
  autoSave(); findAllMatches();
  if (findMatches.length) { findIndex = Math.min(findIndex, findMatches.length-1); highlightMatches(); scrollToMatch(findIndex); }
});
document.getElementById('del-all-btn').addEventListener('click', () => {
  findAllMatches(); if (!findMatches.length) return;
  const count = findMatches.length;
  confirm('Delete All', `Delete ${count} match${count>1?'es':''}?`, () => {
    const re = buildFindRegex(); if (!re) return;
    const text = plainText(); let newText;
    if (document.getElementById('find-in-sel').checked && selectionForFind) {
      const selText = selectionForFind.text.replace(re,'');
      newText = text.slice(0, selectionForFind.start) + selText + text.slice(selectionForFind.end);
      selectionForFind = { ...selectionForFind, text: selText, end: selectionForFind.start + selText.length };
    } else { newText = text.replace(re,''); }
    setEditorText(newText); autoSave(); findMatches = []; findIndex = -1;
    document.getElementById('match-count').textContent = `Deleted ${count}`;
  });
});

// ============================================================
// TTS
// ============================================================
let ttsUtterance = null, ttsSegIdx = 0, ttsSentences = [], ttsEndOffset = null;

function populateVoices() {
  const voices = speechSynthesis.getVoices();
  const sel = document.getElementById('tts-voice');
  const lang = document.getElementById('tts-lang').value;
  sel.innerHTML = '';
  const filtered = voices.filter(v => {
    if (lang === 'ur') return v.lang.startsWith('ur') || v.lang.startsWith('ar');
    if (lang === 'ar') return v.lang.startsWith('ar');
    if (lang === 'fa') return v.lang.startsWith('fa') || v.lang.startsWith('ar');
    if (lang === 'ps') return v.lang.startsWith('ps') || v.lang.startsWith('ar');
    return v.lang.startsWith('en');
  });
  const list = filtered.length ? filtered : voices;
  list.forEach((v, i) => { const opt = document.createElement('option'); opt.value = i; opt.textContent = `${v.name} (${v.lang})`; sel.appendChild(opt); });
}
speechSynthesis.addEventListener('voiceschanged', populateVoices);
document.getElementById('tts-lang').addEventListener('change', populateVoices);
document.getElementById('tts-speed').addEventListener('input', function() {
  document.getElementById('tts-speed-val').textContent = parseFloat(this.value).toFixed(1) + 'x';
});
document.getElementById('tts-toggle-btn').addEventListener('click', () => {
  const panel = document.getElementById('tts-panel');
  panel.classList.toggle('visible');
  document.getElementById('tts-toggle-btn').classList.toggle('active', panel.classList.contains('visible'));
  if (panel.classList.contains('visible')) populateVoices();
});
document.getElementById('tts-play-btn').addEventListener('click', () => startTTS(0));
document.getElementById('tts-pause-btn').addEventListener('click', () => {
  if (speechSynthesis.speaking && !speechSynthesis.paused) speechSynthesis.pause();
  else if (speechSynthesis.paused) speechSynthesis.resume();
});
document.getElementById('tts-stop-btn').addEventListener('click', stopTTS);
document.getElementById('tts-cursor-btn').addEventListener('click', () => {
  const sel = window.getSelection(); let offset = 0;
  if (sel && sel.rangeCount) {
    const pre = document.createRange(); pre.selectNodeContents(editor); pre.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
    offset = pre.toString().length;
  }
  startTTS(offset);
});
document.getElementById('tts-selected-btn').addEventListener('click', () => {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) { showToast('Select some text first.'); return; }
  const range = sel.getRangeAt(0);
  const pre = document.createRange(); pre.selectNodeContents(editor); pre.setEnd(range.startContainer, range.startOffset);
  const start = pre.toString().length;
  startTTS(start, start + sel.toString().length);
});

// DOUBLE-CLICK TTS
editor.addEventListener('dblclick', () => {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  const pre = document.createRange();
  pre.selectNodeContents(editor);
  pre.setEnd(range.startContainer, range.startOffset);
  const offset = pre.toString().length;
  if (ttsActive) stopTTS();
  startTTS(offset);
});

function splitSentences(text) {
  const segs = []; const re = /[^.!?\n]+[.!?\n]*/g; let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0].trim()) segs.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }
  if (!segs.length && text.trim()) segs.push({ text, start: 0, end: text.length });
  return segs;
}
function startTTS(fromOffset = 0, toOffset = null) {
  stopTTS();
  const text = plainText();
  const safeStart = Math.max(0, Math.min(fromOffset, text.length));
  const safeEnd = typeof toOffset === 'number' ? Math.max(safeStart, Math.min(toOffset, text.length)) : text.length;
  ttsEndOffset = safeEnd;
  const fromText = text.slice(safeStart, safeEnd);
  ttsSentences = splitSentences(fromText).map(s => ({ ...s, start: s.start+safeStart, end: s.end+safeStart }));
  ttsSegIdx = 0;
  ttsActive = true;
  ttsToken++;
  // Fallback path (no CSS.highlights API) still needs its old innerHTML-rewrite approach,
  // so remember the pre-play markup and restore it verbatim on stop — otherwise every TTS
  // session strips bold/italic/table/etc. formatting from the document. With the highlight
  // API available, we never touch innerHTML at all and this snapshot stays unused.
  ttsPrePlayHtml = ttsHighlightsSupported ? null : editor.innerHTML;
  speakNext(ttsToken);
}
function speakNext(myToken) {
  if (myToken !== ttsToken || !ttsActive) return;
  if (ttsSegIdx >= ttsSentences.length) { clearTTSHighlight(); ttsActive = false; return; }
  const seg = ttsSentences[ttsSegIdx];
  const mode = document.getElementById('tts-mode').value;
  if (mode === 'sentence') {
    highlightTTSRange(seg.start, seg.end, 'sentence');
    scrollToTTSRange(seg.start);
    speak(seg.text, myToken, () => {
      if (myToken !== ttsToken) return;
      ttsSegIdx++; speakNext(myToken);
    });
  } else {
    // Compute word offsets once, against the same snapshot startTTS captured. Recomputing
    // from a fresh plainText() every step used to make offsets drift once the DOM had been
    // rewritten by the previous highlight (and destroyed by the user's cursor moving).
    const fullText = plainText();
    const wordsAbs = [];
    let pos = seg.start;
    (seg.text.match(/\S+/g) || []).forEach(word => {
      const idx = fullText.indexOf(word, pos);
      if (idx >= 0) { wordsAbs.push({ text: word, start: idx, end: idx+word.length }); pos = idx+word.length; }
    });
    let wi = 0;
    function speakWord() {
      if (myToken !== ttsToken || !ttsActive) return;
      if (wi >= wordsAbs.length) { ttsSegIdx++; speakNext(myToken); return; }
      const w = wordsAbs[wi];
      highlightTTSRange(w.start, w.end, 'word');
      scrollToTTSRange(w.start);
      speak(w.text, myToken, () => {
        if (myToken !== ttsToken) return;
        wi++; speakWord();
      });
    }
    speakWord();
  }
}
function speak(text, myToken, onEnd) {
  const voices = speechSynthesis.getVoices();
  const langCode = document.getElementById('tts-lang').value;
  const voiceIdx = parseInt(document.getElementById('tts-voice').value) || 0;
  const rate = parseFloat(document.getElementById('tts-speed').value);
  const utt = new SpeechSynthesisUtterance(text);
  utt.rate = rate;
  const filtered = voices.filter(v => {
    if (langCode === 'ur') return v.lang.startsWith('ur') || v.lang.startsWith('ar');
    if (langCode === 'ar') return v.lang.startsWith('ar');
    if (langCode === 'fa') return v.lang.startsWith('fa') || v.lang.startsWith('ar');
    if (langCode === 'ps') return v.lang.startsWith('ps') || v.lang.startsWith('ar');
    return v.lang.startsWith('en');
  });
  const list = filtered.length ? filtered : voices;
  if (list[voiceIdx]) utt.voice = list[voiceIdx];
  // Gate stale callbacks: cancelled utterances still fire onend/onerror asynchronously.
  // Without the token guard, dblclick (stopTTS then startTTS) or the reminder cancel path
  // used to double-advance the new session's segment index and race the two loops.
  const guarded = () => { if (myToken === ttsToken) onEnd(); };
  utt.onend = guarded; utt.onerror = guarded;
  ttsUtterance = utt; speechSynthesis.speak(utt);
}
function stopTTS() {
  ttsActive = false;
  ttsEndOffset = null;
  ttsToken++; // invalidate any in-flight utterance callback before touching engine state
  speechSynthesis.cancel();
  clearTTSHighlight();
}
// Walk editor text nodes, map plainText-style character offsets to a live DOM Range.
// <br> counts as one character (matches innerText's newline). Returns null on failure.
function ttsRangeAtOffsets(start, end) {
  try {
    const range = document.createRange();
    let pos = 0, startSet = false;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        if (n.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
        if (n.nodeName === 'BR') return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_SKIP;
      },
    });
    let node = walker.nextNode();
    while (node) {
      const len = node.nodeType === 3 ? node.nodeValue.length : 1; // <br> == 1
      const nextPos = pos + len;
      if (!startSet && start <= nextPos) {
        if (node.nodeType === 3) range.setStart(node, Math.max(0, start - pos));
        else range.setStartBefore(node);
        startSet = true;
      }
      if (startSet && end <= nextPos) {
        if (node.nodeType === 3) range.setEnd(node, Math.max(0, end - pos));
        else range.setEndAfter(node);
        return range;
      }
      pos = nextPos;
      node = walker.nextNode();
    }
    if (startSet) { range.setEnd(editor, editor.childNodes.length); return range; }
  } catch (_) { /* fall through */ }
  return null;
}
function highlightTTSRange(start, end, type) {
  if (ttsHighlightsSupported) {
    const range = ttsRangeAtOffsets(start, end);
    ttsHighlightSentence.clear(); ttsHighlightWord.clear();
    if (range) (type === 'word' ? ttsHighlightWord : ttsHighlightSentence).add(range);
    return;
  }
  // Fallback: rewrite innerHTML (destroys formatting for this session — restored on stop).
  const text = plainText();
  const before = escapeHtml(text.slice(0, start)).replace(/\n/g,'<br>');
  const mid = escapeHtml(text.slice(start, end));
  const after = escapeHtml(text.slice(end)).replace(/\n/g,'<br>');
  const cls = type === 'word' ? 'tts-word-highlight' : 'tts-sentence-highlight';
  editor.innerHTML = before + `<mark class="${cls}" data-tts-current="1">${mid}</mark>` + after;
}
function clearTTSHighlight() {
  if (ttsHighlightsSupported) {
    ttsHighlightSentence.clear();
    ttsHighlightWord.clear();
    return;
  }
  // Fallback: restore the pre-play markup verbatim rather than rebuilding from plainText,
  // which would replace bold/italic/tables with <br>-only text.
  if (ttsPrePlayHtml !== null) {
    editor.innerHTML = ttsPrePlayHtml;
    ttsPrePlayHtml = null;
    if (typeof updateLineNumbers === 'function') updateLineNumbers();
    if (typeof updateStats === 'function') updateStats();
  }
}
function scrollToTTSRange(offset) {
  requestAnimationFrame(() => {
    if (ttsHighlightsSupported) {
      const range = ttsRangeAtOffsets(offset, offset + 1);
      if (range) {
        const rect = range.getBoundingClientRect();
        const editorRect = editor.getBoundingClientRect();
        const top = editorScroll.scrollTop + (rect.top - editorRect.top);
        editorScroll.scrollTo({ top: Math.max(0, top - editorScroll.clientHeight/2 + rect.height/2), behavior:'smooth' });
        return;
      }
    } else {
      const mark = editor.querySelector('mark[data-tts-current="1"]');
      if (mark) { editorScroll.scrollTo({ top: Math.max(0, mark.offsetTop - editorScroll.clientHeight/2 + mark.offsetHeight/2), behavior:'smooth' }); return; }
    }
    const text = plainText();
    const linesBefore = text.slice(0, offset).split('\n').length;
    const lh = parseFloat(getComputedStyle(editor).lineHeight) || 28;
    editorScroll.scrollTo({ top: Math.max(0, (linesBefore-1)*lh - editorScroll.clientHeight/2), behavior:'smooth' });
  });
}

// Speak short text (for reminders). Never interrupts an active document TTS — the reminder
// fires the notification and skips its voice announcement in that case, since cancelling
// speechSynthesis mid-utterance both cuts the user off and used to race the doc loop.
function speakShort(text) {
  if (ttsActive || speechSynthesis.speaking || speechSynthesis.pending) return;
  const utt = new SpeechSynthesisUtterance(text);
  utt.rate = parseFloat(document.getElementById('tts-speed').value) || 1;
  speechSynthesis.speak(utt);
}

// ============================================================
// AI FEATURES
// ============================================================
document.getElementById('ai-close').addEventListener('click', () => {
  document.getElementById('ai-panel').classList.remove('visible');
  document.getElementById('ai-toggle-btn').classList.remove('active');
});
document.getElementById('ai-toggle-btn').addEventListener('click', () => {
  const panel = document.getElementById('ai-panel');
  panel.classList.toggle('visible');
  document.getElementById('ai-toggle-btn').classList.toggle('active', panel.classList.contains('visible'));
});

async function runAI(prompt) {
  const resultEl = document.getElementById('ai-result');
  const statusEl = document.getElementById('ai-status');
  const actionsEl = document.getElementById('ai-result-actions');
  resultEl.style.display = 'block';
  resultEl.textContent = '';
  actionsEl.style.display = 'none';
  statusEl.textContent = '⏳ Thinking…';
  document.getElementById('ai-send-btn').disabled = true;
  try {
    const result = await aiCall([{ role: 'user', content: prompt }]);
    // Parse reminder tags from AI response
    const reminderMatch = result.match(/\[\[REMINDER:([^\]]+)\]\]/);
    let displayResult = result;
    if (reminderMatch) {
      const params = {};
      reminderMatch[1].split('|').forEach(p => { const [k,v] = p.split('='); if(k&&v) params[k.trim()] = v.trim(); });
      if (params.title && params.datetime) {
        const rm = { id: uid(), title: params.title, message: params.message || params.title, datetime: params.datetime, repeat: params.repeat || 'none', createdAt: Date.now() };
        reminders.push(rm); saveReminders();
        displayResult = result.replace(reminderMatch[0], `✅ Reminder "${params.title}" set for ${new Date(params.datetime).toLocaleString()}`);
      }
    }
    resultEl.textContent = displayResult;
    actionsEl.style.display = 'flex';
    statusEl.textContent = '';
  } catch (e) {
    if (e.message === 'NO_KEY') {
      statusEl.textContent = '⚠ Please enter your AI API key in Settings → AI Settings.';
      resultEl.style.display = 'none';
    } else if (e.message === 'OFFLINE') {
      statusEl.textContent = '⚠ No internet connection. AI features require internet.';
      resultEl.style.display = 'none';
    } else {
      statusEl.textContent = `Error: ${e.message}`;
      resultEl.style.display = 'none';
    }
  }
  document.getElementById('ai-send-btn').disabled = false;
}

document.getElementById('ai-send-btn').addEventListener('click', sendAI);
document.getElementById('ai-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAI(); }
});

function sendAI() {
  const input = document.getElementById('ai-input').value.trim();
  if (!input) return;
  const text = plainText();
  const sel = window.getSelection();
  const selectedText = sel && !sel.isCollapsed ? sel.toString() : '';
  const contextText = selectedText || (text.length > 3000 ? text.slice(0,3000) + '…' : text);
  const systemPrompt = `You are a helpful writing assistant. Detect the user's language and respond in the same language unless they ask for a specific language. If the user includes a command like "[[REMINDER:...]]", generate that tag with the correct format: [[REMINDER:title=...|datetime=ISO_DATE|message=...|repeat=none]]. Current date: ${new Date().toISOString()}.`;
  const fullPrompt = contextText ? `Context (${selectedText?'selected text':'document'}):\n${contextText}\n\nUser request: ${input}` : input;
  runAI(fullPrompt);
}

// Quick action buttons
document.querySelectorAll('.ai-qbtn').forEach(btn => {
  btn.addEventListener('click', () => {
    const action = btn.dataset.action;
    const text = plainText();
    const sel = window.getSelection();
    const selectedText = sel && !sel.isCollapsed ? sel.toString() : '';
    const contextText = selectedText || (text.length > 3000 ? text.slice(0,3000) + '…' : text);
    const lang = document.getElementById('ai-lang-sel').value;
    let prompt = '';
    if (action === 'summarize') prompt = `Summarize the following text concisely:\n\n${contextText}`;
    else if (action === 'simplify') prompt = `Rewrite the following text in simpler, clearer language:\n\n${contextText}`;
    else if (action === 'translate') prompt = `Translate the following text to ${lang}. Output only the translated text:\n\n${contextText}`;
    else if (action === 'expand') prompt = `Expand and elaborate on the following text, adding more detail and depth:\n\n${contextText}`;
    else if (action === 'fix') prompt = `Fix the grammar, spelling, and punctuation in the following text. Output only the corrected text:\n\n${contextText}`;
    else if (action === 'topic') {
      prompt = `Generate a creative, inspiring writing topic or prompt. Make it specific and engaging. Return just the topic/prompt, nothing else.`;
    }
    document.getElementById('ai-input').value = '';
    runAI(prompt);
  });
});

// AI result actions
document.getElementById('ai-insert').addEventListener('click', () => {
  const text = document.getElementById('ai-result').textContent;
  if (!text) return;
  editor.focus();
  const sel = window.getSelection();
  if (sel && sel.rangeCount) {
    const range = sel.getRangeAt(0); range.collapse(false);
    const lines = text.split('\n');
    const frag = document.createDocumentFragment();
    lines.forEach((l, i) => { if (i>0) frag.appendChild(document.createElement('br')); frag.appendChild(document.createTextNode(l)); });
    range.insertNode(frag); range.collapse(false); sel.removeAllRanges(); sel.addRange(range);
  } else { setEditorText(plainText() + '\n\n' + text); }
  updateLineNumbers(); updateStats(); autoSave();
});
document.getElementById('ai-save-doc').addEventListener('click', () => {
  const text = document.getElementById('ai-result').textContent;
  if (!text) return;
  autoSave();
  currentDoc = normalizeDoc({ id: uid(), title: 'AI Output', contentHtml: textToHtml(text), contentText: text, content: text, created: Date.now(), modified: Date.now(), bookmarks: [], versions: [], snapshots: [] });
  document.getElementById('doc-title').value = currentDoc.title;
  setEditorText(text); upsertDoc(currentDoc);
  document.getElementById('ai-panel').classList.remove('visible');
});
document.getElementById('ai-copy').addEventListener('click', () => {
  const text = document.getElementById('ai-result').textContent;
  navigator.clipboard.writeText(text).then(() => { document.getElementById('ai-status').textContent = '✓ Copied!'; setTimeout(() => { document.getElementById('ai-status').textContent = ''; }, 1500); });
});
document.getElementById('ai-dl-txt').addEventListener('click', () => {
  const text = document.getElementById('ai-result').textContent;
  downloadFile('ai_output.txt', text, 'text/plain');
});

// ============================================================
// THEME SYSTEM
// ============================================================
const THEMES = ['light', 'dark', 'sepia', 'midnight', 'forest'];
const THEME_ICONS = { light: 'fa-sun', dark: 'fa-moon', sepia: 'fa-book', midnight: 'fa-star', forest: 'fa-tree' };

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const icon = THEME_ICONS[theme] || 'fa-palette';
  document.getElementById('theme-btn').innerHTML = `<i class="fa ${icon}"></i>`;
  localStorage.setItem('wordforge_theme', theme);
  document.querySelectorAll('.theme-dot').forEach(dot => dot.classList.toggle('active', dot.dataset.theme === theme));
}

const themePicker = document.getElementById('theme-picker');
document.getElementById('theme-btn').addEventListener('click', (e) => {
  const rect = e.currentTarget.getBoundingClientRect();
  themePicker.style.right = '10px';
  themePicker.style.bottom = (window.innerHeight - rect.top + 6) + 'px';
  themePicker.classList.toggle('visible');
});
document.querySelectorAll('.theme-dot').forEach(dot => {
  dot.addEventListener('click', () => { applyTheme(dot.dataset.theme); themePicker.classList.remove('visible'); });
});
document.addEventListener('click', e => {
  if (!themePicker.contains(e.target) && e.target !== document.getElementById('theme-btn')) {
    themePicker.classList.remove('visible');
  }
});

// ============================================================
// RTL
// ============================================================
document.getElementById('rtl-toggle-btn').addEventListener('click', () => {
  editor.dir = editor.dir === 'rtl' ? 'ltr' : 'rtl';
  document.getElementById('rtl-toggle-btn').classList.toggle('active', editor.dir === 'rtl');
});

// ============================================================
// PRINT
// ============================================================
function preparePrintTitle() {
  const title = getDocTitle ? getDocTitle() : (document.getElementById('doc-title')?.value || 'Untitled Document');
  editor.setAttribute('data-print-title', title);
}
document.getElementById('print-btn').addEventListener('click', () => { preparePrintTitle(); window.print(); });
document.getElementById('print-btn2').addEventListener('click', () => { hideSheet('menu-sheet'); preparePrintTitle(); window.print(); });

// ============================================================
// CALENDAR VIEW
// ============================================================
function renderCalendar() {
  const now = new Date();
  if (calYear === undefined) { calYear = now.getFullYear(); calMonth = now.getMonth(); }
  const docs = getDocs();
  // Build day → docs map
  const dayMap = {};
  docs.forEach(doc => {
    const d = new Date(doc.modified);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (!dayMap[key]) dayMap[key] = [];
    dayMap[key].push(doc);
  });
  const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  document.getElementById('cal-month-label').textContent = `${monthNames[calMonth]} ${calYear}`;
  const grid = document.getElementById('cal-grid');
  grid.innerHTML = '';
  ['Su','Mo','Tu','We','Th','Fr','Sa'].forEach(d => {
    const el = document.createElement('div'); el.className = 'cal-day-name'; el.textContent = d; grid.appendChild(el);
  });
  const firstDay = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth+1, 0).getDate();
  const daysInPrevMonth = new Date(calYear, calMonth, 0).getDate();
  // Prev month days
  for (let i = firstDay - 1; i >= 0; i--) {
    const el = document.createElement('div'); el.className = 'cal-day other-month'; el.textContent = daysInPrevMonth - i; grid.appendChild(el);
  }
  // Current month
  for (let d = 1; d <= daysInMonth; d++) {
    const el = document.createElement('div'); el.className = 'cal-day';
    el.textContent = d;
    const key = `${calYear}-${calMonth}-${d}`;
    const isToday = d === now.getDate() && calMonth === now.getMonth() && calYear === now.getFullYear();
    if (isToday) el.classList.add('today');
    if (dayMap[key]) {
      el.classList.add('has-docs');
      el.title = `${dayMap[key].length} document(s)`;
      el.addEventListener('click', () => showCalDocs(dayMap[key]));
    }
    grid.appendChild(el);
  }
  // Next month
  const totalCells = firstDay + daysInMonth;
  const nextDays = totalCells % 7 === 0 ? 0 : 7 - (totalCells % 7);
  for (let d = 1; d <= nextDays; d++) {
    const el = document.createElement('div'); el.className = 'cal-day other-month'; el.textContent = d; grid.appendChild(el);
  }
  document.getElementById('cal-docs-list').innerHTML = '';
}
function showCalDocs(docs) {
  const list = document.getElementById('cal-docs-list');
  list.innerHTML = '<strong style="font-size:13px;">Documents on this day:</strong><br>';
  docs.forEach(doc => {
    const el = document.createElement('div'); el.className = 'cal-doc-item';
    el.textContent = `📄 ${doc.title}`;
    el.addEventListener('click', () => { loadDoc(doc); hideModal('calendar-modal'); });
    list.appendChild(el);
  });
}
document.getElementById('cal-prev').addEventListener('click', () => { calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; } renderCalendar(); });
document.getElementById('cal-next').addEventListener('click', () => { calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; } renderCalendar(); });
document.getElementById('calendar-btn').addEventListener('click', () => { renderCalendar(); showModal('calendar-modal'); });

// ============================================================
// REMINDERS SYSTEM
// ============================================================
function loadReminders() { try { reminders = JSON.parse(localStorage.getItem('wf_reminders')) || []; } catch { reminders = []; } }
function saveReminders() { try { localStorage.setItem('wf_reminders', JSON.stringify(reminders)); } catch {} }
function renderReminders() {
  const list = document.getElementById('reminders-list');
  if (!reminders.length) { list.innerHTML = '<div class="empty-state">No reminders set</div>'; return; }
  list.innerHTML = reminders.map((r, i) => `
    <div class="reminder-item">
      <div class="reminder-info">
        <div class="reminder-title">🔔 ${escapeHtml(r.title)}</div>
        <div class="reminder-meta">${new Date(r.datetime).toLocaleString()} · ${r.repeat === 'none' ? 'Once' : r.repeat}</div>
        ${r.message ? `<div class="reminder-meta">💬 ${escapeHtml(r.message)}</div>` : ''}
      </div>
      <div class="reminder-actions">
        <button class="btn btn-sm btn-danger rm-del-btn" data-idx="${i}"><i class="fa fa-trash"></i></button>
      </div>
    </div>`).join('');
}

document.getElementById('reminders-btn').addEventListener('click', () => { loadReminders(); renderReminders(); showModal('reminders-modal'); });
document.getElementById('rm-add-btn').addEventListener('click', () => {
  const title = document.getElementById('rm-title').value.trim();
  const msg = document.getElementById('rm-msg').value.trim();
  const date = document.getElementById('rm-date').value;
  const time = document.getElementById('rm-time').value;
  const repeat = document.getElementById('rm-repeat').value;
  if (!title || !date || !time) { showToast('Please fill in title, date, and time.'); return; }
  const datetime = new Date(`${date}T${time}`).toISOString();
  reminders.push({ id: uid(), title, message: msg || title, datetime, repeat, createdAt: Date.now() });
  saveReminders(); renderReminders();
  document.getElementById('rm-title').value = '';
  document.getElementById('rm-msg').value = '';
  // Request notification permission
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
});
document.getElementById('reminders-list').addEventListener('click', e => {
  const del = e.target.closest('.rm-del-btn');
  if (del) { reminders.splice(parseInt(del.dataset.idx), 1); saveReminders(); renderReminders(); }
});
document.getElementById('rm-test-btn').addEventListener('click', () => {
  const msg = document.getElementById('rm-msg').value.trim() || 'Test reminder from WordForge!';
  if ('Notification' in window) {
    Notification.requestPermission().then(perm => {
      if (perm === 'granted') new Notification('WordForge Test', { body: msg });
    });
  }
  if (document.getElementById('rm-voice-toggle').checked) speakShort(msg);
});

function checkReminders() {
  if (!reminders.length) return;
  const now = Date.now();
  let changed = false;
  reminders = reminders.filter((r, i) => {
    const due = new Date(r.datetime).getTime();
    if (now >= due && now <= due + 60000) { // 1 min window
      triggerReminder(r);
      changed = true;
      if (r.repeat === 'none') return false;
      // Update datetime for repeat
      const next = new Date(r.datetime);
      if (r.repeat === 'daily') next.setDate(next.getDate() + 1);
      else if (r.repeat === 'weekly') next.setDate(next.getDate() + 7);
      else if (r.repeat === 'monthly') next.setMonth(next.getMonth() + 1);
      r.datetime = next.toISOString();
      return true;
    }
    return true;
  });
  if (changed) { saveReminders(); renderReminders(); }
}

function triggerReminder(r) {
  // Notification
  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification(r.title, { body: r.message || r.title });
  }
  // Voice (only if enabled and TTS not currently reading)
  const voiceEnabled = localStorage.getItem('wf_reminder_voice') !== 'off';
  if (voiceEnabled && !ttsActive) speakShort(r.message || r.title);
  // Also highlight the reminders button
  const btn = document.getElementById('reminders-btn');
  btn.classList.add('active');
  setTimeout(() => btn.classList.remove('active'), 5000);
}

// Check reminders every 30 seconds
reminderTimer = setInterval(checkReminders, 30000);

// Sync voice toggle preference
document.getElementById('rm-voice-toggle').addEventListener('change', function() {
  localStorage.setItem('wf_reminder_voice', this.checked ? 'on' : 'off');
});

// ============================================================
// SETTINGS
// ============================================================
document.getElementById('settings-btn').addEventListener('click', () => { hideSheet('menu-sheet'); loadAISettings(); showModal('settings-modal'); });
document.getElementById('ai-key-toggle').addEventListener('click', function() {
  const inp = document.getElementById('ai-key-input');
  if (inp.type === 'password') { inp.type = 'text'; this.textContent = 'Hide'; }
  else { inp.type = 'password'; this.textContent = 'Show'; }
});
document.getElementById('ai-save-settings').addEventListener('click', () => {
  const key = document.getElementById('ai-key-input').value.trim();
  const ep = document.getElementById('ai-endpoint-input').value.trim();
  const mdl = document.getElementById('ai-model-input').value.trim();
  if (key) { localStorage.setItem('wf_ai_key', key); AI_CONFIG.apiKey = key; }
  else { localStorage.removeItem('wf_ai_key'); AI_CONFIG.apiKey = ''; }
  if (ep) { localStorage.setItem('wf_ai_endpoint', ep); AI_CONFIG.endpoint = ep; }
  if (mdl) { localStorage.setItem('wf_ai_model', mdl); AI_CONFIG.model = mdl; }
  hideModal('settings-modal');
  showToast('AI settings saved.');
});

// Line numbers toggle
document.getElementById('line-numbers-toggle').addEventListener('change', function() {
  lineNumbers.style.display = this.checked ? '' : 'none';
  localStorage.setItem('wf_line_numbers', this.checked ? '1' : '0');
});
// Ruled lines toggle
document.getElementById('ruled-lines-toggle').addEventListener('change', function() {
  editorScroll.classList.toggle('no-rules', !this.checked);
  localStorage.setItem('wf_ruled_lines', this.checked ? '1' : '0');
});

// Clear all data
document.getElementById('clear-all-btn').addEventListener('click', () => {
  confirm('Clear All Data', 'This will permanently delete ALL documents and settings. Are you absolutely sure?', () => {
    localStorage.clear();
    location.reload();
  });
});

// ============================================================
// MENU/SHEET/MODAL HANDLERS
// ============================================================
document.getElementById('menu-btn').addEventListener('click', () => showSheet('menu-sheet'));
document.getElementById('backdrop').addEventListener('click', () => {
  document.querySelectorAll('.bottom-sheet').forEach(s => s.classList.remove('open'));
  document.getElementById('backdrop').classList.remove('visible');
});
document.getElementById('modal-backdrop').addEventListener('click', hideAllModals);
document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => hideModal(btn.dataset.close));
});

// ============================================================
// KEYBOARD SHORTCUTS
// ============================================================
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
    e.preventDefault();
    const panel = document.getElementById('ai-panel');
    panel.classList.toggle('visible');
    document.getElementById('ai-toggle-btn').classList.toggle('active', panel.classList.contains('visible'));
    if (panel.classList.contains('visible')) document.getElementById('ai-input').focus();
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
    e.preventDefault();
    setFindPanelVisible(!document.getElementById('find-panel').classList.contains('visible'));
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); document.getElementById('save-btn').click(); }
  if (e.key === 'Escape') {
    const aiPanel = document.getElementById('ai-panel');
    if (aiPanel.classList.contains('visible')) { aiPanel.classList.remove('visible'); document.getElementById('ai-toggle-btn').classList.remove('active'); return; }
    if (document.getElementById('find-panel').classList.contains('visible')) { setFindPanelVisible(false); return; }
    hideAllModals();
    document.querySelectorAll('.bottom-sheet').forEach(s => s.classList.remove('open'));
    document.getElementById('backdrop').classList.remove('visible');
    themePicker.classList.remove('visible');
    document.getElementById('table-picker').classList.remove('visible');
  }
  if (e.key === 'Enter' && document.activeElement === document.getElementById('find-input')) {
    e.preventDefault();
    if (e.shiftKey) document.getElementById('find-prev-btn').click();
    else document.getElementById('find-next-btn').click();
  }
});

// PWA settings install button
document.getElementById('pwa-settings-install-btn').addEventListener('click', () => {
  if (window._pwaInstallPrompt) { window._pwaInstallPrompt.prompt(); }
  else { showToast('Install prompt not available. Try from Chrome/Edge on HTTPS, or use Add to Home Screen from your browser menu.', 4000); }
});

// ============================================================
// FEATURE: PWA — SERVICE WORKER REGISTRATION
// ============================================================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('service-worker.js').catch(() => {
      // Service worker not found is expected when running from file://.
      // The app works fully without it.
    });
  });
}

// Capture install prompt
window._pwaInstallPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  window._pwaInstallPrompt = e;
  const banner = document.getElementById('pwa-install-banner');
  if (banner) banner.classList.add('visible');
});
document.getElementById('pwa-install-btn').addEventListener('click', async () => {
  if (!window._pwaInstallPrompt) return;
  window._pwaInstallPrompt.prompt();
  const { outcome } = await window._pwaInstallPrompt.userChoice;
  window._pwaInstallPrompt = null;
  document.getElementById('pwa-install-banner').classList.remove('visible');
});
document.getElementById('pwa-dismiss-btn').addEventListener('click', () => {
  document.getElementById('pwa-install-banner').classList.remove('visible');
});

// ============================================================
// FEATURE: POMODORO / FOCUS TIMER
// ============================================================
(function() {
  const POMO_WORK = 25 * 60;
  const POMO_BREAK = 5 * 60;
  const POMO_SESSION_KEY = 'wf_pomo_sessions';
  let pomoState = 'idle'; // idle | work | break
  let pomoRemaining = POMO_WORK;
  let pomoInterval = null;
  let pomoSessions = 0;

  function loadPomoSessions() {
    try {
      const data = JSON.parse(localStorage.getItem(POMO_SESSION_KEY)) || {};
      const today = new Date().toISOString().slice(0,10);
      pomoSessions = data[today] || 0;
    } catch { pomoSessions = 0; }
  }
  function savePomoSession() {
    try {
      const data = JSON.parse(localStorage.getItem(POMO_SESSION_KEY)) || {};
      const today = new Date().toISOString().slice(0,10);
      data[today] = (data[today] || 0) + 1;
      localStorage.setItem(POMO_SESSION_KEY, JSON.stringify(data));
      // Also save to current document study metadata
      if (currentDoc) {
        if (!currentDoc.study) currentDoc.study = { focusMinutes: 0, pomodoroSessions: 0 };
        currentDoc.study.pomodoroSessions = (currentDoc.study.pomodoroSessions || 0) + 1;
        currentDoc.study.focusMinutes = (currentDoc.study.focusMinutes || 0) + 25;
        upsertDoc(currentDoc);
      }
    } catch {}
  }
  function renderPomo() {
    const mins = Math.floor(pomoRemaining / 60);
    const secs = pomoRemaining % 60;
    document.getElementById('pomo-time').textContent = `${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
    document.getElementById('pomo-label').textContent = pomoState === 'break' ? 'Break' : 'Focus';
    document.getElementById('pomo-sessions').textContent = `Sessions today: ${pomoSessions}`;
    const docLabel = currentDoc ? currentDoc.title.slice(0,28) : '';
    document.getElementById('pomo-doc-label').textContent = docLabel ? `📄 ${docLabel}` : '';
  }
  function startPomo() {
    if (pomoState === 'idle') pomoState = 'work';
    if (pomoInterval) return;
    pomoInterval = setInterval(() => {
      pomoRemaining--;
      if (pomoRemaining <= 0) {
        clearInterval(pomoInterval); pomoInterval = null;
        if (pomoState === 'work') {
          pomoSessions++; savePomoSession();
          pomoState = 'break'; pomoRemaining = POMO_BREAK;
          showToast('🍅 Pomodoro complete! Take a 5-minute break.', 4000);
        } else {
          pomoState = 'work'; pomoRemaining = POMO_WORK;
          showToast('Break over — back to work! 💪', 3000);
        }
        startPomo();
      }
      renderPomo();
    }, 1000);
  }
  function pausePomo() {
    if (pomoInterval) { clearInterval(pomoInterval); pomoInterval = null; }
  }
  function resetPomo() {
    clearInterval(pomoInterval); pomoInterval = null;
    pomoState = 'idle'; pomoRemaining = POMO_WORK;
    renderPomo();
  }
  loadPomoSessions();
  document.getElementById('pomo-start-btn').addEventListener('click', () => { if (pomoState === 'idle') pomoState = 'work'; startPomo(); });
  document.getElementById('pomo-pause-btn').addEventListener('click', pausePomo);
  document.getElementById('pomo-reset-btn').addEventListener('click', resetPomo);
  document.getElementById('pomodoro-btn').addEventListener('click', () => {
    const p = document.getElementById('pomodoro-panel');
    p.classList.toggle('visible');
    document.getElementById('pomodoro-btn').classList.toggle('active', p.classList.contains('visible'));
    renderPomo();
  });
  renderPomo();
})();

// ============================================================
// FEATURE: DOCUMENT OUTLINE
// ============================================================
(function() {
  let outlineOpen = false;
  function buildOutline() {
    const body = document.getElementById('outline-body');
    // Get headings from editor
    const headings = editor.querySelectorAll('h1,h2,h3,h4');
    if (!headings.length) {
      body.innerHTML = '<div class="outline-empty">No headings found.<br>Use H1–H4 formatting to create an outline.</div>';
      return;
    }
    body.innerHTML = '';
    headings.forEach((h, i) => {
      // Ensure heading has an id for navigation
      if (!h.id) h.id = `wf-h-${i}-${Date.now()}`;
      const btn = document.createElement('button');
      btn.className = `outline-item outline-${h.tagName.toLowerCase()}`;
      btn.textContent = h.textContent.slice(0, 60) || '(empty heading)';
      btn.title = h.textContent;
      btn.addEventListener('click', () => {
        h.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (window.innerWidth < 640) {
          document.getElementById('outline-panel').classList.remove('visible');
          outlineOpen = false;
          document.getElementById('outline-btn').classList.remove('active');
        }
      });
      body.appendChild(btn);
    });
  }
  document.getElementById('outline-btn').addEventListener('click', () => {
    const panel = document.getElementById('outline-panel');
    outlineOpen = !outlineOpen;
    panel.classList.toggle('visible', outlineOpen);
    document.getElementById('outline-btn').classList.toggle('active', outlineOpen);
    if (outlineOpen) buildOutline();
  });
  document.getElementById('outline-close').addEventListener('click', () => {
    document.getElementById('outline-panel').classList.remove('visible');
    outlineOpen = false;
    document.getElementById('outline-btn').classList.remove('active');
  });
  // Refresh outline on editor changes (debounced)
  let outlineDebounce = null;
  editor.addEventListener('input', () => {
    if (!outlineOpen) return;
    clearTimeout(outlineDebounce);
    outlineDebounce = setTimeout(buildOutline, 600);
  });
})();

// ============================================================
// FEATURE: DOCUMENT METADATA
// ============================================================
document.getElementById('metadata-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  if (!currentDoc) { showToast('No document open.'); return; }
  const m = currentDoc.metadata || {};
  document.getElementById('meta-subject').value = m.subject || '';
  document.getElementById('meta-due-date').value = m.dueDate || '';
  document.getElementById('meta-status').value = m.status || 'draft';
  document.getElementById('meta-priority').value = m.priority || 'medium';
  document.getElementById('meta-pinned').checked = !!m.pinned;
  document.getElementById('meta-tags-input').value = (m.tags || []).join(', ');
  renderMetaTags(m.tags || []);
  showModal('metadata-modal');
});
function renderMetaTags(tags) {
  const wrap = document.getElementById('meta-tags-preview');
  wrap.innerHTML = tags.map(t => `<span class="meta-tag">${escapeHtml(t)}</span>`).join('');
}
document.getElementById('meta-tags-input').addEventListener('input', function() {
  const tags = this.value.split(',').map(t => t.trim()).filter(Boolean);
  renderMetaTags(tags);
});
document.getElementById('meta-save-btn').addEventListener('click', () => {
  if (!currentDoc) return;
  const tags = document.getElementById('meta-tags-input').value.split(',').map(t => t.trim()).filter(Boolean);
  currentDoc.metadata = {
    subject: document.getElementById('meta-subject').value.trim(),
    tags,
    dueDate: document.getElementById('meta-due-date').value,
    status: document.getElementById('meta-status').value,
    priority: document.getElementById('meta-priority').value,
    pinned: document.getElementById('meta-pinned').checked,
    favorite: currentDoc.metadata?.favorite || false
  };
  upsertDoc(currentDoc); autoSave();
  hideModal('metadata-modal');
  showToast('Metadata saved.');
});

// ============================================================
// FEATURE: DEADLINE TRACKER
// ============================================================
document.getElementById('deadline-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  renderDeadlines('all');
  showModal('deadline-modal');
});
document.querySelectorAll('#deadline-modal .filter-chip').forEach(chip => {
  chip.addEventListener('click', function() {
    document.querySelectorAll('#deadline-modal .filter-chip').forEach(c => c.classList.remove('active'));
    this.classList.add('active');
    renderDeadlines(this.dataset.filter);
  });
});
function renderDeadlines(filter) {
  const docs = getDocs().filter(d => d.metadata?.dueDate);
  const list = document.getElementById('deadline-list');
  const today = new Date().toISOString().slice(0,10);
  const filtered = docs.filter(d => {
    if (filter === 'all') return true;
    if (filter === 'overdue') return d.metadata.dueDate < today;
    if (filter === 'today') return d.metadata.dueDate === today;
    if (filter === 'upcoming') return d.metadata.dueDate > today;
    return true;
  }).sort((a,b) => a.metadata.dueDate.localeCompare(b.metadata.dueDate));
  if (!filtered.length) {
    list.innerHTML = '<div class="empty-state">No documents with due dates found.<br>Set a due date in Document Metadata.</div>';
    return;
  }
  list.innerHTML = filtered.map(d => {
    const dd = d.metadata.dueDate;
    let cls = '', badge = '';
    if (dd < today) { cls = 'deadline-overdue'; badge = '<span class="deadline-badge badge-overdue">OVERDUE</span>'; }
    else if (dd === today) { cls = 'deadline-today'; badge = '<span class="deadline-badge badge-today">DUE TODAY</span>'; }
    else { badge = '<span class="deadline-badge badge-upcoming">Upcoming</span>'; }
    const subj = d.metadata.subject ? `<span>${escapeHtml(d.metadata.subject)}</span>` : '';
    const status = d.metadata.status ? `<span>${d.metadata.status}</span>` : '';
    return `<div class="deadline-item ${cls}" data-id="${d.id}">
      <div class="deadline-title">${escapeHtml(d.title)} ${badge}</div>
      <div class="deadline-meta">
        <span>📅 ${dd}</span>${subj}${status}
      </div>
    </div>`;
  }).join('');
  list.querySelectorAll('.deadline-item').forEach(el => {
    el.addEventListener('click', () => {
      const doc = getDocs().find(d => d.id === el.dataset.id);
      if (doc) { loadDoc(doc); hideModal('deadline-modal'); }
    });
  });
}

// ============================================================
// FEATURE: ACTION ITEM EXTRACTOR
// ============================================================
document.getElementById('action-items-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  renderActionItems();
  showModal('action-items-modal');
});
let _extractedActions = [];
function renderActionItems() {
  const text = plainText();
  const lines = text.split('\n');
  _extractedActions = [];
  const patterns = [
    { re: /^\s*\[\s*\]\s+(.+)/i, type: 'TODO', done: false },
    { re: /^\s*\[x\]\s+(.+)/i, type: 'DONE', done: true },
    { re: /\bTODO[:\s]+(.+)/i, type: 'TODO', done: false },
    { re: /\bACTION[:\s]+(.+)/i, type: 'ACTION', done: false },
    { re: /\bFOLLOW[\s\-]UP[:\s]+(.+)/i, type: 'Follow Up', done: false },
    { re: /\bNEXT STEP[:\s]+(.+)/i, type: 'Next Step', done: false },
    { re: /\bASSIGNED TO[:\s]+(.+)/i, type: 'Assigned', done: false },
    { re: /\bDEADLINE[:\s]+(.+)/i, type: 'Deadline', done: false },
    { re: /\bDUE[:\s]+(.+)/i, type: 'Due', done: false },
  ];
  lines.forEach(line => {
    for (const p of patterns) {
      const m = line.match(p.re);
      if (m) {
        _extractedActions.push({ text: m[1].trim(), type: p.type, done: p.done });
        break;
      }
    }
  });
  const el = document.getElementById('action-items-list');
  if (!_extractedActions.length) {
    el.innerHTML = '<div class="empty-state">No action items found.<br>Use [ ] or [x] checkboxes, or lines starting with TODO:, ACTION:, FOLLOW UP:, etc.</div>';
    return;
  }
  el.innerHTML = _extractedActions.map((a,i) => `
    <div class="action-item">
      <input type="checkbox" ${a.done?'checked':''} data-idx="${i}">
      <div>
        <div class="action-item-text" style="${a.done?'text-decoration:line-through;color:var(--text-muted)':''}">${escapeHtml(a.text)}</div>
        <div class="action-item-type">${a.type}</div>
      </div>
    </div>`).join('');
}
document.getElementById('action-copy-btn').addEventListener('click', () => {
  if (!_extractedActions.length) { showToast('No action items to copy.'); return; }
  const txt = _extractedActions.map(a => `[${a.done?'x':' '}] (${a.type}) ${a.text}`).join('\n');
  navigator.clipboard.writeText(txt).then(() => showToast('Copied!')).catch(() => showToast('Copy failed – try manually.'));
});
document.getElementById('action-insert-btn').addEventListener('click', () => {
  if (!_extractedActions.length) { showToast('No action items to insert.'); return; }
  const lines = ['--- Action Items ---', ..._extractedActions.map(a => `[ ] ${a.text}`)].join('\n');
  editor.focus();
  document.execCommand('insertText', false, '\n' + lines + '\n');
  hideModal('action-items-modal');
  showToast('Action list inserted.');
});

// ============================================================
// FEATURE: SNIPPET LIBRARY
// ============================================================
const SNIPPETS_KEY = 'wf_snippets';
function getSnippets() { try { return JSON.parse(localStorage.getItem(SNIPPETS_KEY)) || []; } catch { return []; } }
function saveSnippets(s) { try { localStorage.setItem(SNIPPETS_KEY, JSON.stringify(s)); } catch {} }
document.getElementById('snippets-btn').addEventListener('click', () => { hideSheet('menu-sheet'); renderSnippets(); showModal('snippets-modal'); });
function renderSnippets() {
  const snippets = getSnippets();
  const el = document.getElementById('snippets-list');
  if (!snippets.length) {
    el.innerHTML = '<div class="empty-state">No snippets yet. Add reusable text above.</div>';
    return;
  }
  el.innerHTML = snippets.map((s,i) => `
    <div class="snippet-item">
      <div class="snippet-info">
        <div class="snippet-name">${escapeHtml(s.name)}</div>
        <div class="snippet-preview">${escapeHtml(s.text.slice(0,60))}…</div>
      </div>
      <div class="snippet-actions">
        <button class="btn btn-primary btn-sm snippet-insert-btn" data-idx="${i}">Insert</button>
        <button class="btn btn-danger btn-sm snippet-del-btn" data-idx="${i}"><i class="fa fa-trash"></i></button>
      </div>
    </div>`).join('');
}
document.getElementById('snippet-add-btn').addEventListener('click', () => {
  const name = document.getElementById('snippet-name-input').value.trim();
  const text = document.getElementById('snippet-text-input').value.trim();
  if (!name || !text) { showToast('Enter a name and text for the snippet.'); return; }
  const s = getSnippets();
  s.push({ id: uid(), name, text });
  saveSnippets(s);
  document.getElementById('snippet-name-input').value = '';
  document.getElementById('snippet-text-input').value = '';
  renderSnippets();
  showToast('Snippet saved.');
});
document.getElementById('snippets-list').addEventListener('click', e => {
  const ins = e.target.closest('.snippet-insert-btn');
  const del = e.target.closest('.snippet-del-btn');
  const snippets = getSnippets();
  if (ins) {
    const s = snippets[parseInt(ins.dataset.idx)];
    if (s) {
      editor.focus();
      document.execCommand('insertText', false, s.text);
      hideModal('snippets-modal');
      showToast(`Inserted: ${s.name}`);
    }
  }
  if (del) {
    const idx = parseInt(del.dataset.idx);
    confirm('Delete Snippet', `Delete "${snippets[idx]?.name}"?`, () => {
      snippets.splice(idx, 1); saveSnippets(snippets); renderSnippets();
    });
  }
});

// ============================================================
// FEATURE: RUBRIC BUILDER
// ============================================================
const RUBRICS_KEY = 'wf_rubrics';
function getRubrics() { try { return JSON.parse(localStorage.getItem(RUBRICS_KEY)) || []; } catch { return []; } }
function saveRubrics(r) { try { localStorage.setItem(RUBRICS_KEY, JSON.stringify(r)); } catch {} }
document.getElementById('rubric-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  renderRubricRows();
  renderSavedRubrics();
  showModal('rubric-modal');
});
function makeRubricRow(criterion='', c1='', c3='', c4='') {
  return `<div class="rubric-row">
    <input type="text" class="rb-criterion" placeholder="Criterion…" value="${escapeHtml(criterion)}">
    <input type="text" class="rb-c1" placeholder="Beginning…" value="${escapeHtml(c1)}">
    <input type="text" class="rb-c3" placeholder="Meeting…" value="${escapeHtml(c3)}">
    <input type="text" class="rb-c4" placeholder="Exceeding…" value="${escapeHtml(c4)}">
    <button class="btn btn-danger btn-sm rb-del-row" style="padding:0;width:28px;height:28px;">✕</button>
  </div>`;
}
function renderRubricRows() {
  const el = document.getElementById('rubric-rows');
  if (!el.children.length) el.innerHTML = makeRubricRow() + makeRubricRow() + makeRubricRow();
}
document.getElementById('rubric-add-row-btn').addEventListener('click', () => {
  document.getElementById('rubric-rows').insertAdjacentHTML('beforeend', makeRubricRow());
});
document.getElementById('rubric-rows').addEventListener('click', e => {
  if (e.target.closest('.rb-del-row')) {
    const rows = document.getElementById('rubric-rows').children;
    if (rows.length > 1) e.target.closest('.rubric-row').remove();
  }
});
function collectRubric() {
  const title = document.getElementById('rubric-title-input').value.trim() || 'Rubric';
  const rows = Array.from(document.getElementById('rubric-rows').children).map(r => ({
    criterion: r.querySelector('.rb-criterion').value.trim(),
    c1: r.querySelector('.rb-c1').value.trim(),
    c3: r.querySelector('.rb-c3').value.trim(),
    c4: r.querySelector('.rb-c4').value.trim()
  })).filter(r => r.criterion);
  return { title, rows };
}
document.getElementById('rubric-insert-btn').addEventListener('click', () => {
  const { title, rows } = collectRubric();
  if (!rows.length) { showToast('Add at least one criterion.'); return; }
  let html = `<p><strong>${escapeHtml(title)}</strong></p>`;
  html += '<table class="wf-table"><thead><tr><th>Criterion</th><th>1 – Beginning</th><th>3 – Meeting</th><th>4 – Exceeding</th></tr></thead><tbody>';
  rows.forEach(r => { html += `<tr><td>${escapeHtml(r.criterion)}</td><td>${escapeHtml(r.c1)}</td><td>${escapeHtml(r.c3)}</td><td>${escapeHtml(r.c4)}</td></tr>`; });
  html += '</tbody></table>';
  editor.focus();
  document.execCommand('insertHTML', false, html);
  hideModal('rubric-modal');
  showToast('Rubric inserted.');
});
document.getElementById('rubric-save-template-btn').addEventListener('click', () => {
  const { title, rows } = collectRubric();
  if (!rows.length) { showToast('Add at least one criterion.'); return; }
  const r = getRubrics();
  r.push({ id: uid(), title, rows, created: Date.now() });
  saveRubrics(r);
  renderSavedRubrics();
  showToast(`Rubric "${title}" saved.`);
});
function renderSavedRubrics() {
  const rubrics = getRubrics();
  const el = document.getElementById('rubric-saved-list');
  if (!rubrics.length) { el.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">No saved rubrics yet.</div>'; return; }
  el.innerHTML = rubrics.map((r,i) => `
    <div class="rubric-saved-item">
      <div class="rubric-saved-info">${escapeHtml(r.title)} <small style="color:var(--text-muted);">(${r.rows.length} rows)</small></div>
      <button class="btn btn-secondary btn-sm rb-load-btn" data-idx="${i}">Load</button>
      <button class="btn btn-danger btn-sm rb-del-saved-btn" data-idx="${i}"><i class="fa fa-trash"></i></button>
    </div>`).join('');
}
document.getElementById('rubric-saved-list').addEventListener('click', e => {
  const rubrics = getRubrics();
  const loadBtn = e.target.closest('.rb-load-btn');
  const delBtn = e.target.closest('.rb-del-saved-btn');
  if (loadBtn) {
    const r = rubrics[parseInt(loadBtn.dataset.idx)];
    document.getElementById('rubric-title-input').value = r.title;
    document.getElementById('rubric-rows').innerHTML = r.rows.map(row => makeRubricRow(row.criterion, row.c1, row.c3, row.c4)).join('');
  }
  if (delBtn) {
    const idx = parseInt(delBtn.dataset.idx);
    confirm('Delete Rubric', `Delete "${rubrics[idx]?.title}"?`, () => { rubrics.splice(idx,1); saveRubrics(rubrics); renderSavedRubrics(); });
  }
});

// ============================================================
// FEATURE: MANUAL SNAPSHOTS
// ============================================================
document.getElementById('snapshots-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  renderSnapshots();
  showModal('snapshots-modal');
});
function renderSnapshots() {
  const doc = currentDoc ? getDoc(currentDoc.id) : null;
  const snaps = doc?.snapshots || [];
  const el = document.getElementById('snapshots-list');
  if (!snaps.length) { el.innerHTML = '<div class="empty-state">No snapshots yet. Save one above.</div>'; return; }
  el.innerHTML = snaps.slice().reverse().map((s,i) => `
    <div class="snapshot-item">
      <div class="snapshot-info">
        <div class="snapshot-name">${escapeHtml(s.name)}</div>
        <div class="snapshot-meta">${formatDate(s.ts)} · ${computeStats(s.contentText||'').words} words</div>
      </div>
      <div class="snapshot-actions">
        <button class="btn btn-secondary btn-sm snap-restore-btn" data-idx="${snaps.length-1-i}">Restore</button>
        <button class="btn btn-secondary btn-sm snap-new-doc-btn" data-idx="${snaps.length-1-i}" title="Duplicate as new doc">📋</button>
        <button class="btn btn-danger btn-sm snap-del-btn" data-idx="${snaps.length-1-i}"><i class="fa fa-trash"></i></button>
      </div>
    </div>`).join('');
}
document.getElementById('snapshot-save-btn').addEventListener('click', () => {
  if (!currentDoc) { showToast('No document open.'); return; }
  const name = document.getElementById('snapshot-name-input').value.trim() || `Snapshot ${new Date().toLocaleString()}`;
  const state = captureCurrentDocState();
  const docs = getDocs();
  const doc = docs.find(d => d.id === currentDoc.id);
  if (!doc) { showToast('Save document first.'); return; }
  if (!doc.snapshots) doc.snapshots = [];
  doc.snapshots.push({ id: uid(), name, ts: Date.now(), contentHtml: state.html, contentText: state.text });
  saveDocs(docs);
  currentDoc.snapshots = doc.snapshots;
  document.getElementById('snapshot-name-input').value = '';
  renderSnapshots();
  showToast(`Snapshot "${name}" saved.`);
});
document.getElementById('snapshots-list').addEventListener('click', e => {
  const doc = currentDoc ? getDoc(currentDoc.id) : null; if (!doc) return;
  const snaps = doc.snapshots || [];
  const restore = e.target.closest('.snap-restore-btn');
  const newDoc = e.target.closest('.snap-new-doc-btn');
  const del = e.target.closest('.snap-del-btn');
  if (restore) {
    const s = snaps[parseInt(restore.dataset.idx)];
    confirm('Restore Snapshot', `Restore "${s.name}"? Current unsaved changes will be lost.`, () => {
      setEditorHtml(s.contentHtml || textToHtml(s.contentText||'')); autoSave(); hideModal('snapshots-modal');
    });
  }
  if (newDoc) {
    const s = snaps[parseInt(newDoc.dataset.idx)];
    autoSave();
    currentDoc = normalizeDoc({ id: uid(), title: s.name + ' (copy)', contentHtml: s.contentHtml, contentText: s.contentText, created: Date.now(), modified: Date.now() });
    document.getElementById('doc-title').value = currentDoc.title;
    setEditorHtml(currentDoc.contentHtml);
    autoSave(); hideModal('snapshots-modal');
    showToast('Snapshot duplicated as new document.');
  }
  if (del) {
    const idx = parseInt(del.dataset.idx);
    confirm('Delete Snapshot', `Delete "${snaps[idx]?.name}"?`, () => {
      const docs2 = getDocs(); const d2 = docs2.find(d=>d.id===doc.id);
      if (d2) { d2.snapshots.splice(idx,1); saveDocs(docs2); currentDoc.snapshots = d2.snapshots; renderSnapshots(); }
    });
  }
});

// ============================================================
// FEATURE: PRESENTATION MODE
// ============================================================
document.getElementById('presentation-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  const title = document.getElementById('doc-title').value || 'Untitled';
  document.getElementById('presentation-title').textContent = title;
  document.getElementById('presentation-content').innerHTML = editor.innerHTML;
  document.getElementById('presentation-mode').classList.add('active');
});
document.getElementById('presentation-exit').addEventListener('click', () => {
  document.getElementById('presentation-mode').classList.remove('active');
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('presentation-mode').classList.contains('active')) {
    document.getElementById('presentation-mode').classList.remove('active');
  }
});

// ============================================================
// FEATURE: QR CODE SHARING
// ============================================================
document.getElementById('qr-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  generateQR();
  showModal('qr-modal');
});
function generateQR() {
  const title = document.getElementById('doc-title').value || 'Untitled';
  const text = plainText();
  const MAX_QR = 800;
  const wrap = document.getElementById('qr-canvas-wrap');
  const noteEl = document.getElementById('qr-note');
  const shareEl = document.getElementById('qr-share-text');
  wrap.innerHTML = '';
  // Build share payload
  let payload, note;
  if (text.length <= MAX_QR) {
    payload = `[WordForge] ${title}\n\n${text}`;
    note = 'QR contains full document text.';
  } else {
    payload = `[WordForge Doc] ${title} – ${text.slice(0,300)}… (truncated)`;
    note = `⚠ Document is too long for a full QR code. Showing a 300-character preview. Copy the text to share the full document.`;
  }
  shareEl.value = payload;
  noteEl.textContent = note;
  if (!window.QRCode) {
    wrap.innerHTML = '<div style="font-size:13px;color:var(--text-muted);padding:20px;text-align:center;">QR library not available (offline or blocked). Copy the text below to share.</div>';
    return;
  }
  try {
    new QRCode(wrap, {
      text: payload.slice(0, 1800),
      width: 220, height: 220,
      colorDark: '#1a1a1a', colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.M
    });
  } catch(e) {
    wrap.innerHTML = `<div style="font-size:12px;color:var(--text-muted);padding:10px;">Could not generate QR: ${escapeHtml(e.message)}</div>`;
  }
}
document.getElementById('qr-copy-btn').addEventListener('click', () => {
  const t = document.getElementById('qr-share-text').value;
  navigator.clipboard.writeText(t).then(() => showToast('Copied!')).catch(() => showToast('Copy failed.'));
});
document.getElementById('qr-download-btn').addEventListener('click', () => {
  const wrap = document.getElementById('qr-canvas-wrap');
  const canvas = wrap.querySelector('canvas');
  const img = wrap.querySelector('img');
  if (canvas) {
    const a = document.createElement('a');
    a.download = 'wordforge-qr.png';
    a.href = canvas.toDataURL('image/png');
    a.click();
  } else if (img) {
    const a = document.createElement('a');
    a.download = 'wordforge-qr.png';
    a.href = img.src;
    a.click();
  } else {
    showToast('No QR image to download.');
  }
});

// ============================================================
// FEATURE: TL;DR SUMMARY
// ============================================================
document.getElementById('tldr-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  const resultBox = document.getElementById('tldr-result-box');
  const statusEl = document.getElementById('tldr-status');
  const actionsEl = document.getElementById('tldr-actions');
  resultBox.style.display = 'none';
  resultBox.textContent = '';
  actionsEl.style.display = 'none';
  statusEl.textContent = '';
  showModal('tldr-modal');
  const text = plainText();
  if (!text.trim()) { statusEl.textContent = 'Document is empty.'; return; }
  const key = localStorage.getItem('wf_ai_key') || AI_CONFIG.apiKey;
  if (!key) {
    statusEl.textContent = '⚠ No AI key set. Add your API key in Settings → AI Settings to use TL;DR.';
    return;
  }
  statusEl.textContent = '⏳ Summarising…';
  const truncated = text.length > 4000 ? text.slice(0, 4000) + '…' : text;
  aiCall([{ role: 'user', content: `Please provide a concise TL;DR summary of the following document in 2-4 sentences. Respond in the same language as the document.\n\n---\n${truncated}` }])
    .then(result => {
      statusEl.textContent = '';
      resultBox.style.display = 'block';
      resultBox.textContent = result;
      actionsEl.style.display = 'flex';
    })
    .catch(e => {
      if (e.message === 'NO_KEY') statusEl.textContent = '⚠ Add AI key in Settings → AI Settings.';
      else if (e.message === 'OFFLINE') statusEl.textContent = '⚠ No internet connection.';
      else statusEl.textContent = `Error: ${e.message}`;
    });
});
document.getElementById('tldr-insert-btn').addEventListener('click', () => {
  const txt = document.getElementById('tldr-result-box').textContent;
  if (!txt) return;
  const html = `<p><strong>TL;DR:</strong> ${escapeHtml(txt)}</p><hr>`;
  const saved = editor.innerHTML;
  editor.innerHTML = html + saved;
  autoSave(); hideModal('tldr-modal'); showToast('TL;DR inserted at top.');
});
document.getElementById('tldr-copy-btn').addEventListener('click', () => {
  const txt = document.getElementById('tldr-result-box').textContent;
  navigator.clipboard.writeText(txt).then(() => showToast('Copied!')).catch(() => showToast('Copy failed.'));
});
document.getElementById('tldr-new-doc-btn').addEventListener('click', () => {
  const txt = document.getElementById('tldr-result-box').textContent;
  if (!txt) return;
  autoSave();
  const title = (document.getElementById('doc-title').value || 'Document') + ' – TL;DR';
  currentDoc = normalizeDoc({ id: uid(), title, contentHtml: `<p>${escapeHtml(txt)}</p>`, contentText: txt, created: Date.now(), modified: Date.now() });
  document.getElementById('doc-title').value = currentDoc.title;
  setEditorHtml(currentDoc.contentHtml);
  autoSave(); hideModal('tldr-modal'); showToast('Saved as new document.');
});

// ============================================================
// FEATURE: FLASHCARD GENERATOR
// ============================================================
let _flashcards = [];
let _fcIndex = 0;
let _fcListView = false;
document.getElementById('flashcard-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  _flashcards = [];
  _fcIndex = 0;
  document.getElementById('fc-status').textContent = '';
  document.getElementById('flashcard-deck').style.display = 'none';
  document.getElementById('fc-list-wrap').style.display = 'none';
  showModal('flashcard-modal');
  generateFlashcards();
});
async function generateFlashcards() {
  const statusEl = document.getElementById('fc-status');
  const sel = window.getSelection();
  const selectedText = sel && !sel.isCollapsed ? sel.toString() : '';
  const text = selectedText || plainText();
  if (!text.trim()) { statusEl.textContent = 'Document is empty.'; return; }
  const key = localStorage.getItem('wf_ai_key') || AI_CONFIG.apiKey;
  if (key) {
    statusEl.textContent = '⏳ Generating flashcards with AI…';
    const truncated = text.length > 3000 ? text.slice(0,3000) + '…' : text;
    try {
      const result = await aiCall([{ role: 'user', content: `Create 6-10 flashcard Q&A pairs from the following text. Return ONLY a JSON array with objects {q, a}. No extra text, no markdown fences.\n\n${truncated}` }]);
      let raw = result.trim().replace(/^```json?/, '').replace(/```$/, '').trim();
      _flashcards = JSON.parse(raw);
      statusEl.textContent = '';
    } catch {
      // Fallback to local mode
      _flashcards = makeLocalFlashcards(text);
      statusEl.textContent = '(AI unavailable – using local extraction)';
    }
  } else {
    _flashcards = makeLocalFlashcards(text);
    statusEl.textContent = '(No AI key – using local extraction. Add a key in Settings for better results.)';
  }
  if (!_flashcards.length) { statusEl.textContent = 'Could not extract flashcards from this document.'; return; }
  _fcIndex = 0; _fcListView = false;
  renderFlashcard();
}
function makeLocalFlashcards(text) {
  const cards = [];
  const headings = editor.querySelectorAll('h1,h2,h3');
  headings.forEach(h => {
    const q = h.textContent.trim();
    let next = h.nextElementSibling;
    if (next) { cards.push({ q: `What is covered under: "${q}"?`, a: next.textContent.slice(0,200) }); }
  });
  if (cards.length < 3) {
    const sentences = text.split(/[.!?]/).map(s=>s.trim()).filter(s=>s.length>30 && s.length<200);
    sentences.slice(0,6).forEach(s => { cards.push({ q: s.replace(/\b(\w+)\b$/, '___'), a: s }); });
  }
  return cards.slice(0,10);
}
function renderFlashcard() {
  const deck = document.getElementById('flashcard-deck');
  const listWrap = document.getElementById('fc-list-wrap');
  if (_fcListView) {
    deck.style.display = 'none'; listWrap.style.display = 'block';
    document.getElementById('fc-list').innerHTML = _flashcards.map((c,i) => `
      <li class="fc-list-item"><div class="fc-q">Q: ${escapeHtml(c.q)}</div><div class="fc-a">A: ${escapeHtml(c.a)}</div></li>`).join('');
    document.getElementById('fc-toggle-view-btn').textContent = 'Card View';
  } else {
    listWrap.style.display = 'none'; deck.style.display = 'block';
    const card = document.getElementById('flashcard-card');
    card.classList.remove('flipped');
    document.getElementById('fc-front').textContent = _flashcards[_fcIndex]?.q || '';
    document.getElementById('fc-back').textContent = _flashcards[_fcIndex]?.a || '';
    document.getElementById('fc-counter').textContent = `${_fcIndex+1} / ${_flashcards.length}`;
    document.getElementById('fc-toggle-view-btn').textContent = 'List View';
  }
}
document.getElementById('flashcard-card').addEventListener('click', () => {
  document.getElementById('flashcard-card').classList.toggle('flipped');
});
document.getElementById('fc-prev-btn').addEventListener('click', () => {
  _fcIndex = (_fcIndex - 1 + _flashcards.length) % _flashcards.length; renderFlashcard();
});
document.getElementById('fc-next-btn').addEventListener('click', () => {
  _fcIndex = (_fcIndex + 1) % _flashcards.length; renderFlashcard();
});
document.getElementById('fc-toggle-view-btn').addEventListener('click', () => { _fcListView = !_fcListView; renderFlashcard(); });
document.getElementById('fc-copy-btn').addEventListener('click', () => {
  const txt = _flashcards.map((c,i) => `Q${i+1}: ${c.q}\nA${i+1}: ${c.a}`).join('\n\n');
  navigator.clipboard.writeText(txt).then(() => showToast('Flashcards copied!')).catch(() => showToast('Copy failed.'));
});
document.getElementById('fc-insert-btn').addEventListener('click', () => {
  if (!_flashcards.length) return;
  let html = '<p><strong>Flashcards</strong></p><table class="wf-table"><thead><tr><th>#</th><th>Question</th><th>Answer</th></tr></thead><tbody>';
  _flashcards.forEach((c,i) => { html += `<tr><td>${i+1}</td><td>${escapeHtml(c.q)}</td><td>${escapeHtml(c.a)}</td></tr>`; });
  html += '</tbody></table>';
  editor.focus();
  document.execCommand('insertHTML', false, html);
  hideModal('flashcard-modal'); showToast('Flashcards inserted.');
});

// ============================================================
// FEATURE: PIN LOCK DOCUMENT
// ============================================================
let pendingLoadDoc = null;
async function hashPIN(pin) {
  if (!crypto.subtle) return btoa(pin + 'wf_salt');
  const enc = new TextEncoder();
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(pin + 'wf_salt_v1'));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
}
function buildPinPad(containerId, onComplete) {
  const container = document.getElementById(containerId);
  let entered = '';
  const PIN_LEN = 4;
  function renderDots() {
    const dots = container.querySelectorAll('.pin-dot');
    dots.forEach((d,i) => d.classList.toggle('filled', i < entered.length));
  }
  const pad = container.querySelector('.pin-pad');
  if (!pad) return;
  pad.innerHTML = '';
  [1,2,3,4,5,6,7,8,9,'',0,'⌫'].forEach(k => {
    const btn = document.createElement('button');
    btn.className = 'pin-key';
    btn.textContent = k === '' ? '' : k;
    if (k === '') btn.disabled = true;
    btn.addEventListener('click', () => {
      if (k === '⌫') { entered = entered.slice(0,-1); renderDots(); return; }
      if (k === '' || entered.length >= PIN_LEN) return;
      entered += String(k);
      renderDots();
      if (entered.length === PIN_LEN) { setTimeout(() => onComplete(entered), 200); }
    });
    pad.appendChild(btn);
  });
}
document.getElementById('lock-doc-btn').addEventListener('click', () => {
  hideSheet('menu-sheet');
  if (!currentDoc) { showToast('No document open.'); return; }
  const body = document.getElementById('pin-modal-body');
  const isLocked = currentDoc.lock?.enabled;
  if (isLocked) {
    body.innerHTML = `
      <p style="font-size:13px;color:var(--text-muted);margin-bottom:10px;">This document is currently locked. Enter PIN to unlock/remove.</p>
      <div class="pin-dots">${Array(4).fill('<div class="pin-dot"></div>').join('')}</div>
      <p class="pin-msg" id="pin-modal-msg"></p>
      <div class="pin-pad"></div>
      <div style="margin-top:12px;"><button class="btn btn-danger btn-sm" id="pin-force-remove-btn">Force Remove Lock (no PIN)</button></div>
      <small style="font-size:11px;color:var(--text-muted);display:block;margin-top:8px;">⚠ Basic local protection only. Not encryption.</small>`;
    showModal('pin-modal');
    buildPinPad('pin-modal-body', async (pin) => {
      const hash = await hashPIN(pin);
      const msgEl = document.getElementById('pin-modal-msg');
      if (hash === currentDoc.lock.pinHash) {
        currentDoc.lock = { enabled: false, pinHash: '' };
        upsertDoc(currentDoc); hideModal('pin-modal'); showToast('Lock removed.');
      } else { msgEl.textContent = '✗ Incorrect PIN. Try again.'; document.querySelectorAll('#pin-modal-body .pin-dot').forEach(d=>d.classList.remove('filled')); }
    });
    document.getElementById('pin-force-remove-btn').addEventListener('click', () => {
      confirm('Remove Lock', 'Remove lock without PIN? Content will be accessible.', () => {
        currentDoc.lock = { enabled: false, pinHash: '' }; upsertDoc(currentDoc); hideModal('pin-modal'); showToast('Lock removed.');
      });
    });
  } else {
    body.innerHTML = `
      <p style="font-size:13px;color:var(--text-muted);margin-bottom:10px;">Set a 4-digit PIN to lock this document. Content will be hidden in the document list until unlocked.</p>
      <div class="pin-dots">${Array(4).fill('<div class="pin-dot"></div>').join('')}</div>
      <p class="pin-msg" id="pin-modal-msg"></p>
      <div class="pin-pad"></div>
      <small style="font-size:11px;color:var(--text-muted);display:block;margin-top:8px;">⚠ Basic local protection only. Not military-grade encryption. Do not use for highly sensitive data.</small>`;
    let firstPin = '';
    showModal('pin-modal');
    const msgEl = () => document.getElementById('pin-modal-msg');
    buildPinPad('pin-modal-body', async (pin) => {
      if (!firstPin) {
        firstPin = pin;
        msgEl().textContent = 'Confirm PIN: enter again.';
        document.querySelectorAll('#pin-modal-body .pin-dot').forEach(d => d.classList.remove('filled'));
        buildPinPad('pin-modal-body', async (pin2) => {
          if (pin2 !== firstPin) {
            msgEl().textContent = '✗ PINs do not match. Try again.';
            firstPin = '';
            document.querySelectorAll('#pin-modal-body .pin-dot').forEach(d => d.classList.remove('filled'));
          } else {
            const hash = await hashPIN(pin2);
            currentDoc.lock = { enabled: true, pinHash: hash };
            upsertDoc(currentDoc); hideModal('pin-modal'); showToast('Document locked.');
          }
        });
      }
    });
  }
});
function showPinUnlock(doc) {
  const pad = document.getElementById('unlock-pad');
  const msg = document.getElementById('unlock-msg');
  const dots = document.getElementById('unlock-dots');
  dots.innerHTML = Array(4).fill('<div class="pin-dot"></div>').join('');
  msg.textContent = '';
  pad.innerHTML = '';
  showModal('pin-unlock-modal');
  let entered = '';
  const PIN_LEN = 4;
  function renderDots() {
    document.querySelectorAll('#unlock-dots .pin-dot').forEach((d,i) => d.classList.toggle('filled', i < entered.length));
  }
  [1,2,3,4,5,6,7,8,9,'',0,'⌫'].forEach(k => {
    const btn = document.createElement('button');
    btn.className = 'pin-key';
    btn.textContent = k === '' ? '' : k;
    if (k === '') btn.disabled = true;
    btn.addEventListener('click', async () => {
      if (k === '⌫') { entered = entered.slice(0,-1); renderDots(); return; }
      if (k === '' || entered.length >= PIN_LEN) return;
      entered += String(k);
      renderDots();
      if (entered.length === PIN_LEN) {
        const hash = await hashPIN(entered);
        if (hash === doc.lock.pinHash) {
          hideModal('pin-unlock-modal');
          pendingLoadDoc = null;
          _doLoadDoc(doc);
        } else {
          msg.textContent = '✗ Incorrect PIN.';
          entered = '';
          renderDots();
        }
      }
    });
    pad.appendChild(btn);
  });
}


function init() {
  // Load theme
  const savedTheme = localStorage.getItem('wordforge_theme') || 'light';
  applyTheme(savedTheme);

  // Load editor settings
  const lnOn = localStorage.getItem('wf_line_numbers') !== '0';
  const rlOn = localStorage.getItem('wf_ruled_lines') !== '0';
  document.getElementById('line-numbers-toggle').checked = lnOn;
  document.getElementById('ruled-lines-toggle').checked = rlOn;
  if (!lnOn) lineNumbers.style.display = 'none';
  if (!rlOn) editorScroll.classList.add('no-rules');

  // Load AI settings
  loadAISettings();

  // Load reminders
  loadReminders();

  // Load reminder voice preference
  const voicePref = localStorage.getItem('wf_reminder_voice');
  if (voicePref !== null) document.getElementById('rm-voice-toggle').checked = voicePref !== 'off';

  // Load documents and migrate old plain-text records to the safer rich-document schema
  const docs = getDocs();
  if (docs.length) saveDocs(docs);
  if (docs.length) {
    loadDoc(docs[0]);
  } else {
    currentDoc = normalizeDoc({ id: uid(), title: 'Untitled Document', contentHtml: '', contentText: '', content: '', created: Date.now(), modified: Date.now(), bookmarks: [], versions: [], snapshots: [] });
    document.getElementById('doc-title').value = currentDoc.title;
  }

  // Set default date/time for reminder form
  const now = new Date();
  const pad = n => String(n).padStart(2,'0');
  document.getElementById('rm-date').value = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`;
  document.getElementById('rm-time').value = `${pad(now.getHours())}:${pad(now.getMinutes())}`;

  updateLineNumbers();
  updateStats();
  startVersionTimer();
  populateVoices();

  // Request notification permission proactively if reminders exist
  if (reminders.length && 'Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}


// ============================================================
// HUB SIDEBAR — UI CONTROLLER
// ============================================================
(function() {
  const hubBtn = document.getElementById('hub-dropdown-btn');
  const hubSidebar = document.getElementById('hub-sidebar');
  const hubCloseBtn = document.getElementById('hub-sidebar-close');
  const hubTabs = document.querySelectorAll('.hub-tab');
  const hubPanels = document.querySelectorAll('.hub-panel');

  function openHub() {
    hubSidebar.classList.add('open');
    hubBtn.classList.add('active');
  }
  function closeHub() {
    hubSidebar.classList.remove('open');
    hubBtn.classList.remove('active');
  }
  hubBtn.addEventListener('click', () => {
    hubSidebar.classList.contains('open') ? closeHub() : openHub();
  });
  hubCloseBtn.addEventListener('click', closeHub);

  hubTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      hubTabs.forEach(t => t.classList.remove('active'));
      hubPanels.forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      const panel = document.getElementById('hub-panel-' + tab.dataset.tab);
      if (panel) panel.classList.add('active');
    });
  });

  // Close on backdrop click outside sidebar
  document.addEventListener('click', (e) => {
    if (hubSidebar.classList.contains('open') &&
        !hubSidebar.contains(e.target) &&
        e.target !== hubBtn && !hubBtn.contains(e.target)) {
      closeHub();
    }
  }, true);
})();

// ============================================================
// FEATURE 1: AI VOICE-TO-VOICE CONVERSATION PARTNER
// ============================================================
(function() {
  // Offline scenario scripts: each script is [{ speaker: 'ai'|'user', text, targetWords }]
  const SCENARIOS = {
    restaurant: [
      { speaker:'ai',   text:"Welcome! Do you have a reservation tonight?" },
      { speaker:'user', text:"No, I don't have a reservation. Do you have a table for two?", targetWords:['table','two','reservation'] },
      { speaker:'ai',   text:"Of course! Right this way. Here are your menus. Can I start you off with something to drink?" },
      { speaker:'user', text:"Yes, I'll have a glass of water, please.", targetWords:['water','please','glass'] },
      { speaker:'ai',   text:"Excellent choice. Are you ready to order, or do you need a few more minutes?" },
      { speaker:'user', text:"I think we're ready. I'd like the pasta and my friend will have the steak.", targetWords:['pasta','steak','ready'] },
      { speaker:'ai',   text:"Great choices! Your food will be ready in about twenty minutes. Enjoy your evening!" },
      { speaker:'user', text:"Thank you so much. It smells wonderful in here!", targetWords:['thank','wonderful','smells'] }
    ],
    directions: [
      { speaker:'ai',   text:"Excuse me, could you help me find the nearest bus station?" },
      { speaker:'user', text:"Sure! Walk straight ahead and turn left at the traffic light.", targetWords:['straight','left','light','turn'] },
      { speaker:'ai',   text:"Is it very far from here? How long does it take to walk?" },
      { speaker:'user', text:"It's about ten minutes on foot. You can't miss it.", targetWords:['minutes','foot','miss'] },
      { speaker:'ai',   text:"Thank you so much! Is there a pharmacy nearby as well?" },
      { speaker:'user', text:"Yes, there's one right next to the bus station. It's open until nine.", targetWords:['pharmacy','next','station'] }
    ],
    hobbies: [
      { speaker:'ai',   text:"What do you like to do in your free time?" },
      { speaker:'user', text:"I enjoy reading books and going for long walks in the park.", targetWords:['reading','books','walks','park'] },
      { speaker:'ai',   text:"That sounds wonderful! What kind of books do you prefer?" },
      { speaker:'user', text:"I love mystery novels. I find them very exciting and unpredictable.", targetWords:['mystery','novels','exciting'] },
      { speaker:'ai',   text:"Have you tried any sports or outdoor activities?" },
      { speaker:'user', text:"Yes, I started cycling last year and I really enjoy it.", targetWords:['cycling','started','enjoy'] }
    ],
    weather: [
      { speaker:'ai',   text:"What do you think of the weather today?" },
      { speaker:'user', text:"It's quite cold and cloudy. I hope it doesn't rain later.", targetWords:['cold','cloudy','rain'] },
      { speaker:'ai',   text:"Me too! I heard the forecast says there might be snow this weekend." },
      { speaker:'user', text:"Really? I should probably buy a warmer coat then.", targetWords:['warmer','coat','buy'] },
      { speaker:'ai',   text:"What's your favourite season and why?" },
      { speaker:'user', text:"I love autumn because the leaves are so beautiful and the air is fresh.", targetWords:['autumn','leaves','beautiful','fresh'] }
    ],
    shopping: [
      { speaker:'ai',   text:"Hello! Can I help you find something today?" },
      { speaker:'user', text:"Yes, I'm looking for a blue jacket in size medium.", targetWords:['blue','jacket','medium','looking'] },
      { speaker:'ai',   text:"Let me check. We have this one — it's on sale for forty dollars." },
      { speaker:'user', text:"That looks nice. Can I try it on, please?", targetWords:['try','please','looks','nice'] },
      { speaker:'ai',   text:"Of course! The fitting rooms are just around the corner." },
      { speaker:'user', text:"Thank you. I'll take it if it fits well.", targetWords:['take','fits','well'] }
    ],
    interview: [
      { speaker:'ai',   text:"Good morning. Please, have a seat. Can you tell me a bit about yourself?" },
      { speaker:'user', text:"Sure. I'm a marketing graduate with two years of experience in digital advertising.", targetWords:['marketing','experience','advertising','graduate'] },
      { speaker:'ai',   text:"What would you say is your greatest strength?" },
      { speaker:'user', text:"I think my greatest strength is problem-solving and working well under pressure.", targetWords:['strength','problem','solving','pressure'] },
      { speaker:'ai',   text:"And where do you see yourself in five years?" },
      { speaker:'user', text:"I hope to be in a leadership role, managing a team and developing new strategies.", targetWords:['leadership','managing','team','strategies'] }
    ]
  };

  let convScript = [];
  let convStep = 0;
  let convActive = false;
  let convRecognition = null;
  let convSpeaking = false;

  const chatBox = document.getElementById('conv-chat-box');
  const statusEl = document.getElementById('conv-status');
  const micBtn = document.getElementById('conv-mic-btn');
  const startBtn = document.getElementById('conv-start-btn');
  const stopBtn = document.getElementById('conv-stop-btn');
  const scenarioSel = document.getElementById('conv-scenario-sel');
  const liveTranscript = document.getElementById('conv-transcript-live');

  function addBubble(text, role) {
    const div = document.createElement('div');
    div.className = 'chat-bubble ' + role;
    div.textContent = text;
    chatBox.appendChild(div);
    chatBox.scrollTop = chatBox.scrollHeight;
  }

  function hubSpeak(text, onDone) {
    convSpeaking = true;
    const utt = new SpeechSynthesisUtterance(text);
    utt.rate = 0.92;
    utt.lang = 'en-US';
    const voices = speechSynthesis.getVoices();
    const eng = voices.find(v => v.lang.startsWith('en') && v.name.toLowerCase().includes('google'))
             || voices.find(v => v.lang.startsWith('en'))
             || voices[0];
    if (eng) utt.voice = eng;
    utt.onend = () => { convSpeaking = false; if (onDone) onDone(); };
    utt.onerror = () => { convSpeaking = false; if (onDone) onDone(); };
    speechSynthesis.cancel();
    speechSynthesis.speak(utt);
  }

  function advanceScript() {
    if (!convActive || convStep >= convScript.length) {
      statusEl.textContent = '✅ Conversation complete! Great work!';
      addBubble('🎉 Scenario complete! You did great!', 'system');
      convActive = false;
      micBtn.disabled = true;
      return;
    }
    const line = convScript[convStep];
    if (line.speaker === 'ai') {
      statusEl.textContent = '🤖 AI is speaking…';
      addBubble(line.text, 'ai');
      hubSpeak(line.text, () => {
        convStep++;
        advanceScript();
      });
    } else {
      // User's turn
      statusEl.textContent = '🎤 Your turn — click Speak and say your line!';
      micBtn.disabled = false;
      addBubble('💬 Your line: "' + line.text + '"', 'system');
    }
  }

  async function callAIConversation(userText) {
    const key = localStorage.getItem('wf_ai_key') || '';
    if (!key || !navigator.onLine) return null;
    try {
      const endpoint = localStorage.getItem('wf_ai_endpoint') || AI_CONFIG.endpoint;
      const model = localStorage.getItem('wf_ai_model') || AI_CONFIG.model;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify({
          model,
          max_tokens: 120,
          temperature: 0.8,
          messages: [
            { role: 'system', content: 'You are a friendly English conversation partner helping a language learner practice. Keep your reply to 1-2 short conversational sentences. Do not use markdown. Be encouraging and natural.' },
            { role: 'user', content: userText }
          ]
        })
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.choices[0].message.content;
    } catch { return null; }
  }

  function computeMatchScore(spoken, target) {
    const spokenWords = spoken.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);
    const targetWords = target.map(w => w.toLowerCase());
    if (!targetWords.length) return 1;
    let matched = 0;
    targetWords.forEach(tw => {
      if (spokenWords.some(sw => sw.includes(tw) || tw.includes(sw))) matched++;
    });
    return matched / targetWords.length;
  }

  function startConversation() {
    convActive = true;
    convStep = 0;
    chatBox.innerHTML = '';
    liveTranscript.textContent = '';
    const scenario = scenarioSel.value;
    convScript = SCENARIOS[scenario] || SCENARIOS.restaurant;
    statusEl.textContent = '🟢 Starting…';
    addBubble('📖 Scenario: ' + scenarioSel.options[scenarioSel.selectedIndex].text, 'system');

    // Check if API key available
    const hasKey = !!(localStorage.getItem('wf_ai_key') || '');
    if (hasKey && navigator.onLine) {
      // AI mode: open-ended conversation
      convScript = null;
      const opener = "Hello! Let's practice English conversation. Tell me about your day or ask me anything!";
      addBubble(opener, 'ai');
      hubSpeak(opener, () => {
        statusEl.textContent = '🎤 Your turn — click Speak!';
        micBtn.disabled = false;
      });
    } else {
      // Offline scripted mode
      advanceScript();
    }
  }

  function stopConversation() {
    convActive = false;
    convSpeaking = false;
    speechSynthesis.cancel();
    if (convRecognition) { try { convRecognition.stop(); } catch(e) {} convRecognition = null; }
    micBtn.disabled = true;
    statusEl.textContent = '⏹ Stopped.';
  }

  function startListening(onResult) {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      statusEl.textContent = '⚠ Speech recognition not supported in this browser.';
      return;
    }
    const recognition = new SpeechRecognition();
    convRecognition = recognition;
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.continuous = false;
    micBtn.classList.add('listening');
    micBtn.innerHTML = '<i class="fa fa-circle-dot"></i> Listening…';
    statusEl.textContent = '🎙 Listening — speak now…';

    recognition.addEventListener('result', (e) => {
      let final = '', interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      liveTranscript.textContent = final || interim;
      if (final) {
        recognition.stop();
        onResult(final.trim());
      }
    });
    recognition.addEventListener('error', (e) => {
      micBtn.classList.remove('listening');
      micBtn.innerHTML = '<i class="fa fa-microphone"></i> Speak';
      statusEl.textContent = '⚠ Mic error: ' + e.error + '. Try again.';
    });
    recognition.addEventListener('end', () => {
      micBtn.classList.remove('listening');
      micBtn.innerHTML = '<i class="fa fa-microphone"></i> Speak';
    });
    try { recognition.start(); } catch(e) {
      statusEl.textContent = '⚠ Cannot start recognition. Check microphone permissions.';
    }
  }

  micBtn.addEventListener('click', () => {
    if (convSpeaking) { speechSynthesis.cancel(); convSpeaking = false; }
    micBtn.disabled = true;

    const hasKey = !!(localStorage.getItem('wf_ai_key') || '');
    const isAIMode = hasKey && navigator.onLine && convScript === null;

    startListening(async (spokenText) => {
      addBubble(spokenText, 'user');
      liveTranscript.textContent = '';
      micBtn.disabled = true;

      if (isAIMode) {
        // Live AI conversation mode
        statusEl.textContent = '⏳ AI is thinking…';
        const reply = await callAIConversation(spokenText);
        const aiResponse = reply || "That's interesting! Can you tell me more?";
        addBubble(aiResponse, 'ai');
        micBtn.disabled = false;
        hubSpeak(aiResponse, () => {
          if (convActive) {
            statusEl.textContent = '🎤 Your turn — click Speak!';
            micBtn.disabled = false;
          }
        });
      } else {
        // Offline scripted mode
        const currentLine = convScript[convStep];
        if (!currentLine || currentLine.speaker !== 'user') return;
        const score = computeMatchScore(spokenText, currentLine.targetWords || []);
        if (score >= 0.7) {
          const fb = document.createElement('div');
          fb.className = 'match-feedback match-success';
          fb.textContent = '✅ Great match! (' + Math.round(score * 100) + '%)';
          chatBox.appendChild(fb);
          chatBox.scrollTop = chatBox.scrollHeight;
          convStep++;
          setTimeout(() => {
            if (convActive) advanceScript();
          }, 600);
        } else {
          const fb = document.createElement('div');
          fb.className = 'match-feedback match-fail';
          fb.textContent = '🔄 Try again! Aim for: ' + (currentLine.targetWords || []).join(', ') + ' (' + Math.round(score * 100) + '% matched)';
          chatBox.appendChild(fb);
          chatBox.scrollTop = chatBox.scrollHeight;
          statusEl.textContent = '🎤 Try again — click Speak';
          micBtn.disabled = false;
        }
      }
    });
  });

  startBtn.addEventListener('click', () => {
    if (!convActive) startConversation();
  });
  stopBtn.addEventListener('click', stopConversation);
})();


// ============================================================
// FEATURE 2: 1-MINUTE MONOLOGUE COACH
// ============================================================
(function() {
  const PROMPTS = [
    "Tell me about your favourite animal and why you love it.",
    "Describe your dream holiday destination.",
    "What is your dream job and why?",
    "Talk about a person who has inspired you.",
    "Describe your hometown or neighbourhood.",
    "What is your favourite food and how is it made?",
    "Talk about a skill you would like to learn.",
    "Describe the best day you've ever had.",
    "What does success mean to you?",
    "Talk about the importance of learning languages.",
    "Describe a typical morning in your life.",
    "What technology do you think will change the world?",
    "Talk about your favourite book or film.",
    "What are the most important qualities in a friend?",
    "Describe a challenge you overcame and what you learned."
  ];

  const GRAMMAR_RULES = [
    { pattern: /\bhe don'?t\b/gi,           fix: "he doesn't",    note: "Third person singular: use 'doesn't'" },
    { pattern: /\bshe don'?t\b/gi,           fix: "she doesn't",   note: "Third person singular: use 'doesn't'" },
    { pattern: /\bit don'?t\b/gi,            fix: "it doesn't",    note: "Third person singular: use 'doesn't'" },
    { pattern: /\bhe have\b/gi,              fix: "he has",        note: "Third person singular: use 'has'" },
    { pattern: /\bshe have\b/gi,             fix: "she has",       note: "Third person singular: use 'has'" },
    { pattern: /\bthey was\b/gi,             fix: "they were",     note: "Plural subject requires 'were'" },
    { pattern: /\bwe was\b/gi,               fix: "we were",       note: "Plural subject requires 'were'" },
    { pattern: /\bi is\b/gi,                 fix: "I am",          note: "First person: use 'I am'" },
    { pattern: /\bdon'?t got\b/gi,           fix: "don't have",    note: "Use 'don't have' instead of 'don't got'" },
    { pattern: /\bain'?t\b/gi,               fix: "isn't / am not",note: "Avoid 'ain't' in formal English" },
    { pattern: /\bmore better\b/gi,          fix: "better",        note: "Double comparative — remove 'more'" },
    { pattern: /\bmost best\b/gi,            fix: "best",          note: "Double superlative — remove 'most'" },
    { pattern: /\bcould of\b/gi,             fix: "could have",    note: "'Could of' should be 'could have'" },
    { pattern: /\bshould of\b/gi,            fix: "should have",   note: "'Should of' should be 'should have'" },
    { pattern: /\bwould of\b/gi,             fix: "would have",    note: "'Would of' should be 'would have'" },
    { pattern: /\bno (one|body) (doesn'?t|don'?t|never)\b/gi, fix: "no one / nobody + positive verb", note: "Avoid double negative" },
    { pattern: /\bcan'?t (no|not)\b/gi,      fix: "cannot / can't", note: "Avoid double negative" },
    { pattern: /\bi seen\b/gi,               fix: "I saw / I have seen", note: "Past tense of 'see' is 'saw'" },
    { pattern: /\bhe seen\b/gi,              fix: "he saw",        note: "Use simple past: 'saw'" },
    { pattern: /\bgoing to went\b/gi,        fix: "going to go",   note: "'Going to' takes base verb form" }
  ];

  const VOCAB_SUGGESTIONS = [
    { simple: /\bgood\b/gi,         upgrade: 'excellent / outstanding / superb',  note: 'More impactful' },
    { simple: /\bbad\b/gi,          upgrade: 'terrible / dreadful / unsatisfactory', note: 'More precise' },
    { simple: /\bbig\b/gi,          upgrade: 'enormous / substantial / significant', note: 'More descriptive' },
    { simple: /\bsmall\b/gi,        upgrade: 'minuscule / modest / compact',      note: 'More vivid' },
    { simple: /\bhappy\b/gi,        upgrade: 'elated / delighted / overjoyed',    note: 'More expressive' },
    { simple: /\bsad\b/gi,          upgrade: 'melancholy / disheartened / forlorn', note: 'More nuanced' },
    { simple: /\bsaid\b/gi,         upgrade: 'stated / exclaimed / mentioned / remarked', note: 'More engaging' },
    { simple: /\bnice\b/gi,         upgrade: 'delightful / pleasant / admirable', note: 'More vivid' },
    { simple: /\bvery\b/gi,         upgrade: 'extremely / remarkably / particularly', note: 'More precise intensifier' },
    { simple: /\bthink\b/gi,        upgrade: 'believe / consider / reckon / argue', note: 'More academic tone' },
    { simple: /\bshow\b/gi,         upgrade: 'demonstrate / illustrate / reveal', note: 'More formal' },
    { simple: /\buse\b/gi,          upgrade: 'utilise / employ / implement',       note: 'More formal register' },
    { simple: /\bstart\b/gi,        upgrade: 'commence / initiate / embark upon', note: 'More formal' },
    { simple: /\bfinish\b/gi,       upgrade: 'conclude / accomplish / complete',  note: 'More polished' },
    { simple: /\bhelp\b/gi,         upgrade: 'assist / support / facilitate',     note: 'More professional' }
  ];

  let monoRecognition = null;
  let monoTimer = null;
  let monoSecondsLeft = 60;
  let monoRunning = false;
  let monoTranscriptText = '';
  let monoInterimText = '';

  const promptBox = document.getElementById('mono-prompt-text');
  const timerEl = document.getElementById('mono-timer');
  const statusEl = document.getElementById('mono-status');
  const liveEl = document.getElementById('mono-transcript-live');
  const feedbackBox = document.getElementById('mono-feedback-box');
  const grammarCards = document.getElementById('mono-grammar-cards');
  const vocabCards = document.getElementById('mono-vocab-cards');
  const newPromptBtn = document.getElementById('mono-new-prompt-btn');
  const startBtn = document.getElementById('mono-start-btn');
  const stopBtn = document.getElementById('mono-stop-btn');

  newPromptBtn.addEventListener('click', () => {
    promptBox.textContent = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
    feedbackBox.style.display = 'none';
  });

  function updateTimerDisplay() {
    timerEl.textContent = monoSecondsLeft;
    timerEl.classList.toggle('urgent', monoSecondsLeft <= 10);
  }

  function insertTranscriptToEditor(text) {
    if (!text.trim()) return;
    const el = document.getElementById('editor');
    el.focus();
    const p = document.createElement('p');
    p.textContent = text.trim();
    el.appendChild(p);
    updateLineNumbers();
    updateStats();
    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(autoSave, 800);
  }

  function analyzeGrammar(text) {
    const errors = [];
    GRAMMAR_RULES.forEach(rule => {
      const matches = text.match(rule.pattern);
      if (matches) {
        matches.slice(0, 1).forEach(m => {
          errors.push({ original: m, fix: rule.fix, note: rule.note });
        });
      }
    });
    return errors;
  }

  function analyzeVocab(text) {
    const suggestions = [];
    VOCAB_SUGGESTIONS.forEach(v => {
      const matches = text.match(v.simple);
      if (matches && suggestions.length < 3) {
        const sample = matches[0];
        if (!suggestions.some(s => s.original === sample)) {
          suggestions.push({ original: sample, upgrade: v.upgrade, note: v.note });
        }
      }
    });
    return suggestions.slice(0, 3);
  }

  function showFeedback(text) {
    const grammar = analyzeGrammar(text);
    const vocab = analyzeVocab(text);
    feedbackBox.style.display = 'block';
    if (grammar.length) {
      grammarCards.innerHTML = grammar.map(e =>
        `<div class="grammar-card">
          <span class="grammar-original">${escapeHtml(e.original)}</span>
          <span class="grammar-arrow">→</span>
          <span class="grammar-fixed">${escapeHtml(e.fix)}</span>
          <div class="grammar-note">${escapeHtml(e.note)}</div>
        </div>`
      ).join('');
    } else {
      grammarCards.innerHTML = '<div style="font-size:12px;color:#16a34a;padding:8px;">✅ No common grammar errors detected!</div>';
    }
    if (vocab.length) {
      vocabCards.innerHTML = vocab.map(v =>
        `<div class="vocab-card">
          <span class="vocab-original">"${escapeHtml(v.original)}"</span>
          <span class="grammar-arrow"> → </span>
          <span class="vocab-upgrade">${escapeHtml(v.upgrade)}</span>
          <div class="vocab-note">${escapeHtml(v.note)}</div>
        </div>`
      ).join('');
    } else {
      vocabCards.innerHTML = '<div style="font-size:12px;color:#6366f1;padding:8px;">⭐ Your vocabulary was already varied!</div>';
    }
  }

  function startMonologue() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      statusEl.textContent = '⚠ Speech recognition not supported in this browser.';
      return;
    }
    if (promptBox.textContent === 'Click "New Prompt" to get a topic') {
      promptBox.textContent = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
    }
    monoRunning = true;
    monoSecondsLeft = 60;
    monoTranscriptText = '';
    monoInterimText = '';
    liveEl.textContent = '';
    feedbackBox.style.display = 'none';
    startBtn.disabled = true;
    stopBtn.disabled = false;
    updateTimerDisplay();
    statusEl.textContent = '🎤 Recording… speak now!';

    monoTimer = setInterval(() => {
      monoSecondsLeft--;
      updateTimerDisplay();
      if (monoSecondsLeft <= 0) {
        stopMonologue(true);
      }
    }, 1000);

    const recognition = new SpeechRecognition();
    monoRecognition = recognition;
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.maxAlternatives = 1;

    recognition.addEventListener('result', (e) => {
      let final = '', interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) {
          final += e.results[i][0].transcript + ' ';
        } else {
          interim += e.results[i][0].transcript;
        }
      }
      if (final) monoTranscriptText += final;
      monoInterimText = interim;
      liveEl.textContent = (monoTranscriptText + interim).trim();
    });

    recognition.addEventListener('error', (e) => {
      statusEl.textContent = '⚠ Mic error: ' + e.error;
    });

    recognition.addEventListener('end', () => {
      if (monoRunning) {
        try { recognition.start(); } catch(e) {}
      }
    });

    try { recognition.start(); } catch(e) {
      statusEl.textContent = '⚠ Cannot access microphone. Check permissions.';
      stopMonologue(false);
    }
  }

  function stopMonologue(fromTimer) {
    monoRunning = false;
    clearInterval(monoTimer);
    monoTimer = null;
    if (monoRecognition) {
      try { monoRecognition.stop(); } catch(e) {}
      monoRecognition = null;
    }
    startBtn.disabled = false;
    stopBtn.disabled = true;
    updateTimerDisplay();

    const fullText = monoTranscriptText.trim();
    if (fullText) {
      insertTranscriptToEditor(fullText);
      statusEl.textContent = fromTimer ? '⏱ Time up! Transcript added to document.' : '⏹ Stopped. Transcript added to document.';
      showFeedback(fullText);
    } else {
      statusEl.textContent = '⏹ Stopped. No speech detected.';
    }
    liveEl.textContent = '';
  }

  startBtn.addEventListener('click', () => { if (!monoRunning) startMonologue(); });
  stopBtn.addEventListener('click', () => { if (monoRunning) stopMonologue(false); });
})();


// ============================================================
// FEATURE 3: BIONIC READING MODE
// ============================================================
(function() {
  const toggle = document.getElementById('bionic-toggle');
  let bionicActive = false;
  let bionicOriginalHTML = null;

  function applyBionicReading() {
    const editorEl = document.getElementById('editor');
    if (bionicOriginalHTML === null) bionicOriginalHTML = editorEl.innerHTML;
    // Walk text nodes only, wrap first ~45% of each word in <b>
    function processNode(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent;
        if (!text.trim()) return;
        const html = text.replace(/\b([a-zA-Z]{2,})\b/g, (word) => {
          const cutoff = Math.ceil(word.length * 0.45);
          return '<b class="bionic-bold">' + escapeHtml(word.slice(0, cutoff)) + '</b>' + escapeHtml(word.slice(cutoff));
        });
        if (html !== escapeHtml(text)) {
          const span = document.createElement('span');
          span.innerHTML = html;
          node.parentNode.replaceChild(span, node);
        }
      } else if (node.nodeType === Node.ELEMENT_NODE &&
                 node.tagName !== 'B' && node.tagName !== 'SCRIPT' &&
                 node.tagName !== 'STYLE' && !node.classList.contains('bionic-bold')) {
        Array.from(node.childNodes).forEach(processNode);
      }
    }
    Array.from(editorEl.childNodes).forEach(processNode);
    editorEl.setAttribute('contenteditable', 'false');
    document.getElementById('editor-scroll').classList.add('bionic-mode');
  }

  function removeBionicReading() {
    const editorEl = document.getElementById('editor');
    if (bionicOriginalHTML !== null) {
      editorEl.innerHTML = bionicOriginalHTML;
      bionicOriginalHTML = null;
    }
    editorEl.setAttribute('contenteditable', 'true');
    document.getElementById('editor-scroll').classList.remove('bionic-mode');
    updateLineNumbers();
    updateStats();
  }

  toggle.addEventListener('change', function() {
    bionicActive = this.checked;
    if (bionicActive) {
      applyBionicReading();
      showToast('Bionic Reading ON — editor is read-only. Toggle off to edit.');
    } else {
      removeBionicReading();
      showToast('Bionic Reading OFF — editing restored.');
    }
  });

  // Automatically disable bionic when user tries to type
  document.getElementById('editor').addEventListener('keydown', () => {
    if (bionicActive) {
      toggle.checked = false;
      bionicActive = false;
      removeBionicReading();
    }
  });
})();


// ============================================================
// FEATURE 4: AMBIENT SOUNDSCAPE MIXER (Web Audio API)
// ============================================================
(function() {
  let audioCtx = null;
  const activeNodes = {};

  function getCtx() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }

  function makeWhiteNoise(ctx) {
    const bufferSize = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    return src;
  }

  function makePinkNoise(ctx) {
    const bufferSize = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    return src;
  }

  function makeRain(ctx) {
    // Layered white noise with low-pass filter for rain texture
    const bufferSize = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(2, bufferSize, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * (0.4 + 0.3 * Math.abs(Math.sin(i * 0.0001)));
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1800;
    filter.Q.value = 0.5;
    src.connect(filter);
    return { sourceNode: src, outputNode: filter };
  }

  function makeBinaural(ctx) {
    // 40 Hz gamma binaural: left ear gets 200 Hz, right gets 240 Hz
    const merger = ctx.createChannelMerger(2);
    const leftOsc = ctx.createOscillator();
    const rightOsc = ctx.createOscillator();
    leftOsc.frequency.value = 200;
    rightOsc.frequency.value = 240;
    leftOsc.type = 'sine';
    rightOsc.type = 'sine';
    const leftGain = ctx.createGain();
    const rightGain = ctx.createGain();
    leftGain.gain.value = 0.4;
    rightGain.gain.value = 0.4;
    leftOsc.connect(leftGain);
    rightOsc.connect(rightGain);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    leftOsc.start();
    rightOsc.start();
    return { sourceNode: null, outputNode: merger, oscillators: [leftOsc, rightOsc] };
  }

  function startSound(type, volume) {
    stopSound(type);
    const ctx = getCtx();
    const gainNode = ctx.createGain();
    gainNode.gain.value = volume;
    gainNode.connect(ctx.destination);
    let nodeData;
    if (type === 'white') {
      const src = makeWhiteNoise(ctx);
      src.connect(gainNode);
      src.start();
      nodeData = { sourceNode: src, gainNode };
    } else if (type === 'pink') {
      const src = makePinkNoise(ctx);
      src.connect(gainNode);
      src.start();
      nodeData = { sourceNode: src, gainNode };
    } else if (type === 'rain') {
      const rain = makeRain(ctx);
      rain.outputNode.connect(gainNode);
      rain.sourceNode.start();
      nodeData = { sourceNode: rain.sourceNode, gainNode };
    } else if (type === 'binaural') {
      const bin = makeBinaural(ctx);
      bin.outputNode.connect(gainNode);
      nodeData = { oscillators: bin.oscillators, gainNode };
    }
    activeNodes[type] = nodeData;
  }

  function stopSound(type) {
    const node = activeNodes[type];
    if (!node) return;
    try {
      if (node.sourceNode) node.sourceNode.stop();
      if (node.oscillators) node.oscillators.forEach(o => { try { o.stop(); } catch(e){} });
      node.gainNode.disconnect();
    } catch(e) {}
    delete activeNodes[type];
  }

  function setVolume(type, volume) {
    const node = activeNodes[type];
    if (node && node.gainNode) node.gainNode.gain.setTargetAtTime(volume, getCtx().currentTime, 0.05);
  }

  const trackMap = {
    white: { btn: document.getElementById('snd-white-btn'), vol: document.getElementById('snd-white') },
    rain:  { btn: document.getElementById('snd-rain-btn'),  vol: document.getElementById('snd-rain') },
    pink:  { btn: document.getElementById('snd-pink-btn'),  vol: document.getElementById('snd-pink') },
    binaural: { btn: document.getElementById('snd-binaural-btn'), vol: document.getElementById('snd-binaural') }
  };

  Object.entries(trackMap).forEach(([type, { btn, vol }]) => {
    btn.addEventListener('click', () => {
      if (activeNodes[type]) {
        stopSound(type);
        btn.textContent = 'Off';
        btn.classList.remove('on');
      } else {
        const v = parseFloat(vol.value) || 0.3;
        vol.value = v || 0.3;
        startSound(type, parseFloat(vol.value));
        btn.textContent = 'On';
        btn.classList.add('on');
      }
    });
    vol.addEventListener('input', function() {
      if (activeNodes[type]) {
        setVolume(type, parseFloat(this.value));
      }
    });
  });

  document.getElementById('snd-stop-all-btn').addEventListener('click', () => {
    Object.keys(trackMap).forEach(type => {
      stopSound(type);
      trackMap[type].btn.textContent = 'Off';
      trackMap[type].btn.classList.remove('on');
      trackMap[type].vol.value = 0;
    });
  });
})();


// ============================================================
// FEATURE 5: TONE & MOOD SENTIMENT ANALYZER
// ============================================================
(function() {
  const MOOD_LEXICON = {
    positive:    ['happy','joy','love','excellent','wonderful','amazing','great','fantastic','beautiful','perfect','brilliant','exciting','delightful','superb','magnificent','thrilled','proud','grateful','inspired','hopeful','confident','cheerful','radiant','success','triumph','celebrate','enjoy','treasure'],
    academic:    ['therefore','however','furthermore','consequently','thus','analysis','research','evidence','conclude','argument','hypothesis','theory','demonstrate','illustrate','significantly','moreover','nevertheless','indicate','suggest','propose','examine','consider','evaluate','assess','compare','contrast','define','explain'],
    urgent:      ['immediately','urgent','critical','deadline','must','need','important','now','quickly','asap','emergency','priority','crucial','vital','essential','time','pressure','due','overdue','warning','alert','danger','serious','extreme'],
    creative:    ['imagine','dream','create','design','artistic','inspire','unique','original','vivid','color','paint','craft','build','sculpt','poetic','metaphor','story','narrative','character','world','fantasy','adventure','magic','wonder'],
    descriptive: ['beautiful','vivid','lush','expansive','detailed','intricate','elaborate','textured','layered','nuanced','rich','deep','complex','subtle','delicate','sharp','bold','graceful','elegant','striking'],
    negative:    ['bad','terrible','awful','horrible','hate','angry','sad','miserable','worried','anxious','frustrated','disappointed','depressed','afraid','lonely','confused','fail','wrong','problem','difficult','hard','struggle','pain','suffering','loss']
  };

  const MOOD_PROFILES = [
    { key:'positive',    emoji:'🌟', label:'Confident / Happy',      color:'#22c55e' },
    { key:'academic',    emoji:'🎓', label:'Academic / Analytical',  color:'#6366f1' },
    { key:'urgent',      emoji:'🔥', label:'Passionate / Urgent',    color:'#f59e0b' },
    { key:'creative',    emoji:'🎨', label:'Creative / Imaginative', color:'#ec4899' },
    { key:'descriptive', emoji:'🌿', label:'Descriptive / Vivid',    color:'#14b8a6' },
    { key:'negative',    emoji:'🌧', label:'Tense / Concerned',      color:'#ef4444' }
  ];

  const moodEmoji  = document.getElementById('mood-emoji');
  const moodLabel  = document.getElementById('mood-label');
  const moodBar    = document.getElementById('mood-bar');
  const moodSub    = document.getElementById('mood-sub');
  const moodPill   = document.getElementById('mood-pill');

  let moodDebounce = null;

  function analyzeMood(text) {
    if (!text || text.trim().split(/\s+/).length < 3) {
      return null;
    }
    const words = text.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);
    const total = words.length;
    const scores = {};
    MOOD_PROFILES.forEach(p => { scores[p.key] = 0; });
    words.forEach(word => {
      Object.entries(MOOD_LEXICON).forEach(([key, list]) => {
        if (list.includes(word)) scores[key]++;
      });
    });

    let bestKey = null, bestScore = 0;
    Object.entries(scores).forEach(([key, score]) => {
      if (score > bestScore) { bestScore = score; bestKey = key; }
    });

    const intensity = Math.min(100, Math.round((bestScore / Math.max(1, total * 0.08)) * 100));
    const profile = MOOD_PROFILES.find(p => p.key === bestKey) || MOOD_PROFILES[0];
    return { profile, intensity, score: bestScore };
  }

  function updateMoodDisplay() {
    const text = document.getElementById('editor').innerText.replace(/\u00a0/g, ' ');
    const result = analyzeMood(text);
    if (!result) {
      moodEmoji.textContent = '✏️';
      moodLabel.textContent = 'Keep writing to detect mood…';
      moodBar.style.width = '0%';
      moodBar.style.background = '#10b981';
      moodSub.textContent = '';
      moodPill.textContent = '✏️ Neutral';
      return;
    }
    const { profile, intensity } = result;
    moodEmoji.textContent = profile.emoji;
    moodLabel.textContent = profile.emoji + ' ' + profile.label;
    moodBar.style.width = intensity + '%';
    moodBar.style.background = profile.color;
    moodSub.textContent = 'Intensity: ' + intensity + '%';
    moodPill.textContent = profile.emoji + ' ' + profile.label.split(' / ')[0];
  }

  document.getElementById('editor').addEventListener('input', () => {
    clearTimeout(moodDebounce);
    moodDebounce = setTimeout(updateMoodDisplay, 1200);
  });
})();


// ============================================================
// RE-RUN INIT (now with hub features loaded)
// ============================================================
init();
