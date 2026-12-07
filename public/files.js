// Repository files module for Paste Board.
//
// Write mode: a picker lists the files of a GitHub repository (scripts only by default)
// and the writer ticks the ones to share. The selection is saved on the board as
//   files: [{ repo: 'owner/name', ref: 'branch', path: 'dir/file.ext' }]
// Read mode: the "Files" view loads every selected file from raw.githubusercontent.com
// and shows it as plain text (never rendered or executed), with a copy button per file.
//
// Usage (see app.js):
//   const files = PasteFiles.create({ pane, defaultRepo, getToken, onSave, toast });
//   files.show(board.files)   // render the read view
//   files.openPicker(board.files)
//   files.reload()            // fetch the files again
(function (global) {
  'use strict';

  const SCRIPT_EXT = new Set(('js mjs cjs ts mts cts jsx tsx py pyw sh bash zsh fish ksh ps1 psm1 psd1 bat cmd vbs ' +
    'rb pl pm php go rs java kt kts scala groovy gradle swift m mm c h cc cpp cxx hpp hh cs fs fsx vb lua r jl dart ' +
    'ex exs erl hs clj cljs elm nim zig sql awk sed tcl ahk applescript coffee vue svelte').split(' '));
  const SCRIPT_NAMES = new Set(['makefile', 'dockerfile', 'rakefile', 'gemfile', 'justfile', 'procfile', 'vagrantfile', 'jenkinsfile']);
  const MAX_SHOW = 512 * 1024; // characters shown per file
  const MAX_FILES = 100;

  const isScript = (path) => {
    const name = path.split('/').pop().toLowerCase();
    if (SCRIPT_NAMES.has(name)) return true;
    const dot = name.lastIndexOf('.');
    return dot > 0 && SCRIPT_EXT.has(name.slice(dot + 1));
  };
  const keyOf = (f) => `${f.repo}@${f.ref}:${f.path}`;
  const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');
  const rawUrl = (f) => `https://raw.githubusercontent.com/${f.repo}/${encodeURIComponent(f.ref)}/${encPath(f.path)}`;
  const webUrl = (f) => `https://github.com/${f.repo}/blob/${encodeURIComponent(f.ref)}/${encPath(f.path)}`;
  const validRepo = (r) => /^[\w.-]+\/[\w.-]+$/.test(r);

  function h(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null) e.append(c);
    return e;
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {
      const ta = h('textarea', { style: 'position:fixed;opacity:0' });
      ta.value = text;
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  }

  function create(opts) {
    const { pane, getToken, onSave } = opts;
    const toast = opts.toast || (() => {});
    let current = [];
    let shownKey = '';
    const cache = new Map(); // raw url -> Promise<{text}|{error}>

    // ------------------------------------------------------------ read view
    function fetchFile(f) {
      const url = rawUrl(f);
      if (!cache.has(url)) {
        cache.set(url, fetch(url, { cache: 'no-store' }).then(async (res) => {
          if (res.status === 404) return { error: 'Not found. The file may have been moved, or the repository is private.' };
          if (!res.ok) return { error: `Could not load (HTTP ${res.status}).` };
          const text = await res.text();
          if (text.slice(0, 8000).includes('\u0000')) return { error: 'Binary file, not shown.' };
          return { text };
        }).catch(() => ({ error: 'Could not reach GitHub.' })));
      }
      return cache.get(url);
    }

    function render() {
      pane.replaceChildren();
      if (!current.length) {
        pane.append(h('p', { class: 'empty' }, 'No repository files selected for this board. ',
          document.body.classList.contains('is-writer') ? 'Use “📁 Scripts” to pick some.' : 'The input side can pick scripts to show here.'));
        return;
      }
      const texts = new Map();
      const copyAll = h('button', { class: 'small', onclick: async () => {
        const all = current.map((f) => texts.has(keyOf(f)) ? `// ===== ${f.path} =====\n${texts.get(keyOf(f))}` : null).filter(Boolean).join('\n\n');
        toast((await copyText(all)) ? 'Copied all files' : 'Copy failed', false);
      } }, '📄 Copy all');
      pane.append(h('div', { class: 'files-head' },
        h('span', {}, `${current.length} file${current.length === 1 ? '' : 's'} from GitHub, shown as plain text`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'small', onclick: () => reload() }, '⟳ Reload'),
        copyAll));

      for (const f of current) {
        const body = h('pre', { class: 'file-body' }, 'Loading…');
        const copy = h('button', { class: 'small', disabled: true, onclick: async (ev) => {
          ev.preventDefault();
          toast((await copyText(texts.get(keyOf(f)))) ? `Copied ${f.path.split('/').pop()}` : 'Copy failed', false);
        } }, '📄 Copy');
        const info = h('span', { class: 'file-info' });
        pane.append(h('details', { class: 'file', open: true },
          h('summary', {},
            h('span', { class: 'file-path' }, f.path),
            h('span', { class: 'file-repo' }, `${f.repo}@${f.ref}`),
            info,
            h('span', { class: 'spacer' }),
            h('a', { href: webUrl(f), target: '_blank', rel: 'noopener noreferrer', class: 'file-link', onclick: (e) => e.stopPropagation() }, 'GitHub ↗'),
            copy),
          body));
        fetchFile(f).then((r) => {
          if (r.error) { body.textContent = r.error; body.classList.add('file-error'); return; }
          texts.set(keyOf(f), r.text);
          copy.disabled = false;
          const lines = r.text ? r.text.split('\n').length : 0;
          info.textContent = `${lines.toLocaleString()} lines`;
          body.textContent = r.text.length > MAX_SHOW
            ? r.text.slice(0, MAX_SHOW) + `\n\n… (${(r.text.length - MAX_SHOW).toLocaleString()} more characters; Copy gets the whole file)`
            : r.text || '(empty file)';
        });
      }
    }

    function show(files) {
      current = Array.isArray(files) ? files : [];
      const k = JSON.stringify(current);
      if (k === shownKey) return;
      shownKey = k;
      render();
    }

    function reload() {
      cache.clear();
      render();
    }

    // ------------------------------------------------------------ picker (write mode)
    let dlg;
    const ui = {};
    let selected = new Map(); // key -> file
    let tree = [];            // paths of the loaded repo/ref
    let loadedRepo = '';
    let loadedRef = '';

    async function gh(path) {
      const headers = { Accept: 'application/vnd.github+json' };
      const tok = getToken && getToken();
      if (tok) headers.Authorization = 'Bearer ' + tok;
      const res = await fetch('https://api.github.com' + path, { headers, cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 404) throw new Error('Repository or branch not found (or it is private and no token is set).');
        if (res.headers.get('x-ratelimit-remaining') === '0') throw new Error('GitHub rate limit reached. Try again later or unlock writing with a token.');
        throw new Error(data.message || `GitHub error ${res.status}`);
      }
      return data;
    }

    function buildDialog() {
      ui.repo = h('input', { placeholder: 'owner/repository', spellcheck: 'false', value: opts.defaultRepo || '' });
      ui.ref = h('input', { placeholder: 'branch (default)', spellcheck: 'false', class: 'ref' });
      ui.load = h('button', { type: 'button', onclick: () => loadTree() }, 'Load');
      ui.filter = h('input', { type: 'search', placeholder: 'Filter files…', oninput: () => renderTree() });
      ui.scriptsOnly = h('input', { type: 'checkbox', checked: true, onchange: () => renderTree() });
      ui.msg = h('p', { class: 'picker-msg' });
      ui.list = h('div', { class: 'picker-list' });
      ui.chosen = h('div', { class: 'picker-chosen' });
      ui.count = h('span', { class: 'picker-count' });
      ui.save = h('button', { type: 'button', class: 'primary', onclick: () => saveSelection() }, 'Show to readers');
      for (const i of [ui.repo, ui.ref]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadTree(); } });

      dlg = h('dialog', { class: 'picker' },
        h('h2', {}, 'Repository scripts for this board'),
        h('p', { class: 'picker-help' }, 'Pick files from a GitHub repository. Readers will see them as plain text in the “Files” tab, loaded fresh from GitHub (GitHub may take up to 5 minutes to serve a new version).'),
        h('div', { class: 'picker-row' }, ui.repo, ui.ref, ui.load),
        h('div', { class: 'picker-row' }, ui.filter, h('label', { class: 'picker-check' }, ui.scriptsOnly, ' Scripts only')),
        ui.msg,
        ui.list,
        h('div', { class: 'picker-sel-head' }, 'Selected ', ui.count),
        ui.chosen,
        h('menu', {},
          h('button', { type: 'button', class: 'danger', onclick: () => { selected.clear(); renderChosen(); renderTree(); } }, 'Clear all'),
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', onclick: () => dlg.close() }, 'Cancel'),
          ui.save));
      document.body.append(dlg);
    }

    async function loadTree() {
      const repo = ui.repo.value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$|\/$/g, '');
      ui.repo.value = repo;
      if (!validRepo(repo)) { ui.msg.textContent = 'Enter a repository as owner/name.'; return; }
      ui.msg.textContent = 'Loading files…';
      ui.list.replaceChildren();
      try {
        let ref = ui.ref.value.trim();
        if (!ref) { ref = (await gh(`/repos/${repo}`)).default_branch; ui.ref.value = ref; }
        const data = await gh(`/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
        tree = data.tree.filter((t) => t.type === 'blob').map((t) => t.path).sort();
        loadedRepo = repo;
        loadedRef = ref;
        ui.msg.textContent = data.truncated ? 'This repository is very large; only part of the file list is shown.' : '';
        localStorage.setItem('pasteboard.files.repo', repo);
        renderTree();
      } catch (e) {
        tree = [];
        ui.msg.textContent = e.message;
      }
    }

    function renderTree() {
      const q = ui.filter.value.trim().toLowerCase();
      const scripts = ui.scriptsOnly.checked;
      const shown = tree.filter((p) => (!scripts || isScript(p)) && (!q || p.toLowerCase().includes(q)));
      ui.list.replaceChildren();
      if (!loadedRepo) return;
      if (!shown.length) { ui.list.append(h('p', { class: 'empty' }, scripts ? 'No scripts match. Untick “Scripts only” to see every file.' : 'No files match.')); return; }
      for (const path of shown.slice(0, 2000)) {
        const f = { repo: loadedRepo, ref: loadedRef, path };
        const cb = h('input', { type: 'checkbox', checked: selected.has(keyOf(f)), onchange: () => {
          if (cb.checked) {
            if (selected.size >= MAX_FILES) { cb.checked = false; ui.msg.textContent = `At most ${MAX_FILES} files per board.`; return; }
            selected.set(keyOf(f), f);
          } else selected.delete(keyOf(f));
          renderChosen();
        } });
        ui.list.append(h('label', { class: 'picker-item' }, cb, h('span', {}, path)));
      }
      if (shown.length > 2000) ui.list.append(h('p', { class: 'empty' }, `…and ${shown.length - 2000} more. Use the filter to narrow the list.`));
    }

    function renderChosen() {
      ui.count.textContent = `(${selected.size})`;
      ui.chosen.replaceChildren();
      if (!selected.size) { ui.chosen.append(h('span', { class: 'empty' }, 'Nothing selected')); return; }
      for (const [k, f] of selected) {
        ui.chosen.append(h('span', { class: 'chip', title: `${f.repo}@${f.ref}` }, f.path,
          h('button', { type: 'button', 'aria-label': 'Remove ' + f.path, onclick: () => { selected.delete(k); renderChosen(); renderTree(); } }, '×')));
      }
    }

    async function saveSelection() {
      ui.save.disabled = true;
      ui.msg.textContent = 'Saving…';
      try {
        await onSave([...selected.values()]);
        dlg.close();
      } catch (e) {
        ui.msg.textContent = e.message;
      } finally { ui.save.disabled = false; }
    }

    function openPicker(files) {
      if (!dlg) buildDialog();
      selected = new Map((files || []).map((f) => [keyOf(f), f]));
      ui.msg.textContent = '';
      ui.filter.value = '';
      if (!ui.repo.value) ui.repo.value = localStorage.getItem('pasteboard.files.repo') || '';
      renderChosen();
      dlg.showModal();
      if (ui.repo.value && ui.repo.value.trim() !== loadedRepo) loadTree();
      else renderTree();
    }

    return { show, reload, openPicker };
  }

  global.PasteFiles = { create, isScript };
})(window);
