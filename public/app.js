(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = {
    boardSelect: $('boardSelect'), newBoard: $('newBoardBtn'), renameBoard: $('renameBoardBtn'), deleteBoard: $('deleteBoardBtn'),
    roleBadge: $('roleBadge'), unlock: $('unlockBtn'), lock: $('lockBtn'), live: $('liveDot'),
    viewSeg: $('viewSeg'), format: $('formatSelect'), status: $('status'), copy: $('copyBtn'), save: $('saveBtn'),
    panes: $('panes'), editor: $('editor'), preview: $('preview'), raw: $('raw'), meta: $('meta'),
    keyDialog: $('keyDialog'), keyForm: $('keyForm'), keyInput: $('keyInput'), keyError: $('keyError'), toast: $('toast'),
    refresh: $('refreshBtn'), filesTab: $('filesTab'), filesPane: $('filesPane'), pickFiles: $('pickFilesBtn'),
  };

  const backend = window.PasteBackend.create();
  const github = backend.mode === 'github';
  document.body.classList.add('mode-' + backend.mode);
  const KEY_STORE = github ? 'pasteboard.githubToken' : 'pasteboard.writeKey';
  const state = {
    key: localStorage.getItem(KEY_STORE) || '',
    writer: false,
    boards: [],
    board: null,      // currently loaded board (server copy)
    dirty: false,
    view: '',
  };

  backend.setKey(state.key);

  // Repository scripts: picked in write mode, shown as plain text in the "Files" view
  const files = window.PasteFiles.create({
    pane: el.filesPane,
    defaultRepo: backend.repo || '',
    getToken: () => (github ? state.key : ''),
    isWriter: () => state.writer,
    toast,
    async onSave(list) {
      if (!state.writer || !state.board) throw new Error('Unlock writing first.');
      try {
        const b = await backend.update(state.board.id, { files: list });
        state.board.files = b.files;
        state.board.updatedAt = b.updatedAt;
      } catch (e) { handleWriteError(e); throw e; }
      showFiles();
      renderMeta();
      toast(list.length ? `${list.length} file${list.length === 1 ? '' : 's'} shown to readers` : 'Files removed from this board');
      if (list.length) setView('files');
    },
  });

  function showFiles() {
    const list = (state.board && state.board.files) || [];
    el.filesTab.textContent = list.length ? `Files (${list.length})` : 'Files';
    files.show(list);
  }

  // Texts that differ between the Node server and GitHub Pages
  if (github) {
    $('keyTitle').textContent = 'Unlock writing with GitHub';
    $('keyHelp').innerHTML = 'Only the input side can change boards. Paste a GitHub token that can write to ' +
      '<b></b> (fine-grained token, <i>Contents: Read and write</i>, only this repository). ' +
      'It is kept in this browser only and sent only to GitHub. <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Create a token</a>';
    $('keyHelp').querySelector('b').textContent = backend.repo;
    el.keyInput.placeholder = 'github_pat_…';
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
    updateLiveTitle();
    document.body.classList.toggle('is-writer', writer);
    document.body.classList.toggle('is-reader', !writer);
    el.roleBadge.textContent = writer ? '✍️ Input side' : '👁 Read-only';
    el.roleBadge.className = 'badge ' + (writer ? 'writer' : 'reader');
    el.editor.readOnly = !writer;
    const v = localStorage.getItem('pasteboard.view.' + (writer ? 'writer' : 'reader'));
    const valid = writer ? ['edit', 'split', 'preview', 'files'] : ['preview', 'raw', 'files'];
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

  function updateLiveTitle(error) {
    el.live.title = error ? 'Not connected: ' + error
      : github ? `Checks for updates every ${backend.pollSeconds} seconds and when you return to this tab`
      : 'Live connection';
  }

  function showEmpty() {
    state.board = null;
    el.editor.value = '';
    renderBoards();
    el.raw.textContent = '';
    el.preview.className = 'pane preview md';
    el.preview.innerHTML = '<p class="empty">No boards yet. Unlock writing on the input computer to create the first one.</p>';
    el.meta.textContent = '';
    showFiles();
    markDirty(false);
  }

  // Load the board from the URL / last visit, or the first one. Creates "Default" for a writer with no boards.
  async function openInitialBoard() {
    if (!state.boards.length && state.writer) {
      await backend.create({ name: 'Default', format: 'markdown' });
      state.boards = await backend.list();
    }
    if (!state.boards.length) return showEmpty();
    const want = location.hash.slice(1) || localStorage.getItem('pasteboard.board');
    await loadBoard(state.boards.some((b) => b.id === want) ? want : state.boards[0].id);
  }

  // ---------- board loading ----------
  function showBoard(b) {
    state.board = b;
    el.editor.value = b.content;
    el.format.value = b.format;
    showFiles();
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
    try { showBoard(await backend.get(id)); }
    catch (e) { toast('Could not load board: ' + e.message, true); }
  }

  async function refreshBoards() {
    state.boards = await backend.list();
    renderBoards();
  }

  // ---------- actions ----------
  async function save() {
    if (!state.writer || !state.board) return;
    try {
      setStatus('Saving…');
      const b = await backend.update(state.board.id, { content: el.editor.value, format: el.format.value });
      state.board = b;
      markDirty(false);
      renderMeta();
      toast(github ? 'Saved to GitHub — other computers pick it up within about a minute' : 'Saved — other computers are updated');
    } catch (e) { markDirty(state.dirty); handleWriteError(e); }
  }

  async function newBoard() {
    const name = prompt('Name for the new board:');
    if (!name || !name.trim()) return;
    if (state.dirty && !confirm('You have unsaved changes on this board. Discard them?')) return;
    try {
      const b = await backend.create({ name, format: 'markdown' });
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
      const b = await backend.update(state.board.id, { name });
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
      await backend.remove(state.board.id);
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
      backend.setKey('');
      setRole(false);
      toast((github ? e.message + ' ' : 'Write key rejected. ') + 'This side is now read-only.', true);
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
    el.keyError.textContent = 'Checking…';
    const check = await backend.checkKey(key);
    if (!check.ok) { el.keyError.textContent = check.error; el.keyInput.select(); return; }
    state.key = key;
    localStorage.setItem(KEY_STORE, key);
    backend.setKey(key);
    el.keyDialog.close();
    if (state.board) { el.editor.value = state.board.content; el.format.value = state.board.format; }
    setRole(true);
    markDirty(false);
    toast('This device is now the input side');
    if (!state.board) {
      try { await refreshBoards(); await openInitialBoard(); } catch (e) { handleWriteError(e); }
    }
  });

  el.lock.addEventListener('click', () => {
    if (state.dirty && !confirm('You have unsaved changes. Lock anyway and discard them?')) return;
    localStorage.removeItem(KEY_STORE);
    state.key = '';
    backend.setKey('');
    if (state.board) el.editor.value = state.board.content;
    setRole(false);
    markDirty(false);
    toast('Locked — read-only');
  });

  // ---------- live updates ----------
  function connectEvents() {
    backend.subscribe({
      onLive(ok, error) { el.live.classList.toggle('on', ok); updateLiveTitle(ok ? '' : error); },
      onBoards(boards) {
        state.boards = boards;
        renderBoards();
        if (!state.board && boards.length) openInitialBoard();
      },
      onBoard(b) {
        if (!state.board || b.id !== state.board.id) return;
        if (state.writer && state.dirty) { state.board.files = b.files; showFiles(); return; } // don't clobber local edits
        const changed = b.content !== state.board.content;
        showBoard(b);
        if (changed && !state.writer) {
          el.panes.classList.remove('flash');
          void el.panes.offsetWidth;
          el.panes.classList.add('flash');
        }
      },
      async onDeleted(id) {
        if (state.board && state.board.id === id) {
          state.dirty = false;
          await refreshBoards();
          if (state.boards.length) loadBoard(state.boards[0].id); else showEmpty();
          toast('This board was deleted', true);
        }
      },
    });
  }

  // ---------- wire up ----------
  el.boardSelect.addEventListener('change', () => loadBoard(el.boardSelect.value));
  el.newBoard.addEventListener('click', newBoard);
  el.renameBoard.addEventListener('click', renameBoard);
  el.deleteBoard.addEventListener('click', deleteBoard);
  el.unlock.addEventListener('click', openKeyDialog);
  el.copy.addEventListener('click', copyContent);
  el.refresh.addEventListener('click', () => { backend.refresh(true); if (state.view === 'files') files.reload(); toast('Checking for updates…'); });
  el.pickFiles.addEventListener('click', () => { if (state.board) files.openPicker(state.board.files || []); });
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
      writer = (await backend.checkKey(state.key)).ok;
      if (!writer) { localStorage.removeItem(KEY_STORE); state.key = ''; backend.setKey(''); }
    }
    setRole(writer);
    try {
      await refreshBoards();
      await openInitialBoard();
    } catch (e) { toast('Could not load boards: ' + e.message, true); }
    connectEvents();
  })();
})();
