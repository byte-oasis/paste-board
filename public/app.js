(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = {
    boardSelect: $('boardSelect'), newBoard: $('newBoardBtn'), renameBoard: $('renameBoardBtn'), deleteBoard: $('deleteBoardBtn'),
    roleBadge: $('roleBadge'), unlock: $('unlockBtn'), lock: $('lockBtn'), live: $('liveDot'),
    viewSeg: $('viewSeg'), format: $('formatSelect'), status: $('status'), copy: $('copyBtn'), save: $('saveBtn'),
    panes: $('panes'), editor: $('editor'), preview: $('preview'), raw: $('raw'), meta: $('meta'),
    keyDialog: $('keyDialog'), keyForm: $('keyForm'), keyInput: $('keyInput'), keyError: $('keyError'), toast: $('toast'),
  };

  const KEY_STORE = 'pasteboard.writeKey';
  const state = {
    key: localStorage.getItem(KEY_STORE) || '',
    writer: false,
    boards: [],
    board: null,      // currently loaded board (server copy)
    dirty: false,
    view: '',
  };

  // ---------- api ----------
  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (state.key) headers['X-Write-Key'] = state.key;
    const res = await fetch(path, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
    return data;
  }

  // ---------- ui helpers ----------
  let toastTimer;
  function toast(msg, isError) {
    el.toast.textContent = msg;
    el.toast.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.toast.className = 'toast'), 2200);
  }

  function setStatus(text) { el.status.textContent = text; }

  function fmtTime(ts) {
    return new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function setRole(writer) {
    state.writer = writer;
    document.body.classList.toggle('is-writer', writer);
    document.body.classList.toggle('is-reader', !writer);
    el.roleBadge.textContent = writer ? '✍️ Input side' : '👁 Read-only';
    el.roleBadge.className = 'badge ' + (writer ? 'writer' : 'reader');
    el.editor.readOnly = !writer;
    const v = localStorage.getItem('pasteboard.view.' + (writer ? 'writer' : 'reader'));
    const valid = writer ? ['edit', 'split', 'preview'] : ['preview', 'raw'];
    setView(valid.includes(v) ? v : writer ? 'split' : 'preview', false);
  }

  function setView(view, remember = true) {
    state.view = view;
    if (remember) localStorage.setItem('pasteboard.view.' + (state.writer ? 'writer' : 'reader'), view);
    el.panes.dataset.view = view;
    for (const b of el.viewSeg.querySelectorAll('button')) b.classList.toggle('active', b.dataset.view === view);
    renderOutput();
  }

  function currentText() { return state.writer ? el.editor.value : (state.board ? state.board.content : ''); }
  function currentFormat() { return state.writer ? el.format.value : (state.board ? state.board.format : 'markdown'); }

  function renderOutput() {
    const text = currentText();
    const fmt = currentFormat();
    el.raw.textContent = text;
    if (fmt === 'markdown') {
      el.preview.className = 'pane preview md';
      el.preview.innerHTML = text.trim() ? window.renderMarkdown(text) : '<p class="empty">This board is empty.</p>';
    } else {
      el.preview.className = 'pane preview plain';
      el.preview.textContent = text || 'This board is empty.';
    }
  }

  function renderBoards() {
    const sel = el.boardSelect;
    const cur = state.board && state.board.id;
    sel.innerHTML = '';
    for (const b of state.boards) {
      const o = document.createElement('option');
      o.value = b.id;
      o.textContent = b.name;
      sel.appendChild(o);
    }
    if (cur) sel.value = cur;
  }

  function renderMeta() {
    if (!state.board) { el.meta.textContent = ''; return; }
    const chars = currentText().length;
    el.meta.textContent = `Last saved ${fmtTime(state.board.updatedAt)} · ${chars.toLocaleString()} characters · ${state.board.format === 'markdown' ? 'Markdown' : 'Plain text'}`;
  }

  function markDirty(d) {
    state.dirty = d;
    el.save.disabled = !d;
    setStatus(d ? 'Unsaved changes' : state.board ? 'Saved' : '');
    el.status.classList.toggle('unsaved', d);
    document.title = (d ? '• ' : '') + (state.board ? state.board.name + ' — ' : '') + 'Paste Board';
  }

  // ---------- board loading ----------
  function showBoard(b) {
    state.board = b;
    el.editor.value = b.content;
    el.format.value = b.format;
    renderBoards();
    renderOutput();
    renderMeta();
    markDirty(false);
    localStorage.setItem('pasteboard.board', b.id);
    if (location.hash !== '#' + b.id) history.replaceState(null, '', '#' + b.id);
  }

  async function loadBoard(id) {
    if (state.dirty && !confirm('You have unsaved changes on this board. Discard them?')) {
      el.boardSelect.value = state.board.id;
      return;
    }
    try { showBoard(await api('/api/boards/' + encodeURIComponent(id))); }
    catch (e) { toast('Could not load board: ' + e.message, true); }
  }

  async function refreshBoards() {
    state.boards = await api('/api/boards');
    renderBoards();
  }

  // ---------- actions ----------
  async function save() {
    if (!state.writer || !state.board) return;
    try {
      const b = await api('/api/boards/' + state.board.id, {
        method: 'PUT', body: JSON.stringify({ content: el.editor.value, format: el.format.value }),
      });
      state.board = b;
      markDirty(false);
      renderMeta();
      toast('Saved — other computers are updated');
    } catch (e) { handleWriteError(e); }
  }

  async function newBoard() {
    const name = prompt('Name for the new board:');
    if (!name || !name.trim()) return;
    if (state.dirty && !confirm('You have unsaved changes on this board. Discard them?')) return;
    try {
      const b = await api('/api/boards', { method: 'POST', body: JSON.stringify({ name, format: 'markdown' }) });
      await refreshBoards();
      state.dirty = false;
      showBoard(b);
      el.editor.focus();
      toast(`Board “${b.name}” created`);
    } catch (e) { handleWriteError(e); }
  }

  async function renameBoard() {
    if (!state.board) return;
    const name = prompt('Rename board:', state.board.name);
    if (!name || !name.trim() || name.trim() === state.board.name) return;
    try {
      const b = await api('/api/boards/' + state.board.id, { method: 'PUT', body: JSON.stringify({ name }) });
      state.board.name = b.name;
      state.board.updatedAt = b.updatedAt;
      await refreshBoards();
      markDirty(state.dirty);
      toast('Renamed');
    } catch (e) { handleWriteError(e); }
  }

  async function deleteBoard() {
    if (!state.board) return;
    if (!confirm(`Delete board “${state.board.name}”? This cannot be undone.`)) return;
    try {
      await api('/api/boards/' + state.board.id, { method: 'DELETE' });
      state.dirty = false;
      await refreshBoards();
      await loadBoard(state.boards[0].id);
      toast('Board deleted');
    } catch (e) { handleWriteError(e); }
  }

  async function copyContent() {
    const text = currentText();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for non-secure (http) origins where the Clipboard API is unavailable
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) return toast('Copy failed — select the text and copy manually', true);
    }
    toast('Copied to clipboard');
  }

  function handleWriteError(e) {
    if (e.status === 401) {
      localStorage.removeItem(KEY_STORE);
      state.key = '';
      setRole(false);
      toast('Write key rejected — this side is now read-only', true);
    } else toast(e.message, true);
  }

  // ---------- unlock / lock ----------
  function openKeyDialog() {
    el.keyError.textContent = '';
    el.keyInput.value = '';
    el.keyDialog.showModal();
    el.keyInput.focus();
  }

  el.keyForm.addEventListener('submit', async (ev) => {
    if (ev.submitter && ev.submitter.value === 'cancel') return;
    ev.preventDefault();
    const key = el.keyInput.value.trim();
    const res = await fetch('/api/auth', { headers: { 'X-Write-Key': key } });
    if (!res.ok) { el.keyError.textContent = 'Wrong key.'; el.keyInput.select(); return; }
    state.key = key;
    localStorage.setItem(KEY_STORE, key);
    el.keyDialog.close();
    if (state.board) { el.editor.value = state.board.content; el.format.value = state.board.format; }
    setRole(true);
    markDirty(false);
    toast('This device is now the input side');
  });

  el.lock.addEventListener('click', () => {
    if (state.dirty && !confirm('You have unsaved changes. Lock anyway and discard them?')) return;
    localStorage.removeItem(KEY_STORE);
    state.key = '';
    if (state.board) el.editor.value = state.board.content;
    setRole(false);
    markDirty(false);
    toast('Locked — read-only');
  });

  // ---------- live updates ----------
  function connectEvents() {
    const es = new EventSource('/api/events');
    es.onopen = () => el.live.classList.add('on');
    es.onerror = () => el.live.classList.remove('on');
    es.addEventListener('boards', (ev) => {
      state.boards = JSON.parse(ev.data);
      renderBoards();
    });
    es.addEventListener('board', (ev) => {
      const b = JSON.parse(ev.data);
      if (!state.board || b.id !== state.board.id) return;
      if (state.writer && state.dirty) return; // don't clobber local edits
      const changed = b.content !== state.board.content;
      showBoard(b);
      if (changed && !state.writer) {
        el.panes.classList.remove('flash');
        void el.panes.offsetWidth;
        el.panes.classList.add('flash');
      }
    });
    es.addEventListener('deleted', async (ev) => {
      const { id } = JSON.parse(ev.data);
      if (state.board && state.board.id === id) {
        state.dirty = false;
        await refreshBoards();
        if (state.boards.length) loadBoard(state.boards[0].id);
        toast('This board was deleted', true);
      }
    });
  }

  // ---------- wire up ----------
  el.boardSelect.addEventListener('change', () => loadBoard(el.boardSelect.value));
  el.newBoard.addEventListener('click', newBoard);
  el.renameBoard.addEventListener('click', renameBoard);
  el.deleteBoard.addEventListener('click', deleteBoard);
  el.unlock.addEventListener('click', openKeyDialog);
  el.copy.addEventListener('click', copyContent);
  el.save.addEventListener('click', save);
  el.viewSeg.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) setView(b.dataset.view); });
  el.format.addEventListener('change', () => { markDirty(true); renderOutput(); });

  let previewTimer;
  el.editor.addEventListener('input', () => {
    if (!state.writer) return;
    markDirty(el.editor.value !== state.board.content || el.format.value !== state.board.format);
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => { renderOutput(); renderMeta(); }, 120);
  });
  el.editor.addEventListener('keydown', (ev) => {
    if (ev.key === 'Tab' && !ev.shiftKey) { // insert spaces instead of leaving the field
      ev.preventDefault();
      el.editor.setRangeText('    ', el.editor.selectionStart, el.editor.selectionEnd, 'end');
      el.editor.dispatchEvent(new Event('input'));
    }
  });
  document.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); save(); }
  });
  window.addEventListener('beforeunload', (ev) => { if (state.dirty) { ev.preventDefault(); ev.returnValue = ''; } });
  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (id && (!state.board || id !== state.board.id) && state.boards.some((b) => b.id === id)) loadBoard(id);
  });

  // ---------- start ----------
  (async function init() {
    let writer = false;
    if (state.key) {
      const res = await fetch('/api/auth', { headers: { 'X-Write-Key': state.key } }).catch(() => null);
      writer = !!(res && res.ok);
      if (!writer) { localStorage.removeItem(KEY_STORE); state.key = ''; }
    }
    setRole(writer);
    try {
      await refreshBoards();
      const want = location.hash.slice(1) || localStorage.getItem('pasteboard.board');
      const id = state.boards.some((b) => b.id === want) ? want : state.boards[0].id;
      await loadBoard(id);
    } catch (e) { toast('Could not reach the server: ' + e.message, true); }
    connectEvents();
  })();
})();
