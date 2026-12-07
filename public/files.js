// Repository files module for Paste Board.
//
// Write mode: a picker lists the files of a GitHub repository (scripts only by default)
// and the writer ticks the ones to share. The selection is saved on the board as
//   files: [{ repo: 'owner/name', ref: 'branch', path: 'dir/file.ext' }]
// When the selection is saved, the input side also fetches each file's text and stores
// it in the board ("snapshot": content + fetchedAt). Readers then get the text together
// with the board and never contact GitHub themselves, so it works on networks that block
// GitHub file downloads, and for private repositories.
// Read mode: the "Files" view shows each file as plain text (never rendered or executed),
// with a copy button per file. Entries without a snapshot (too large, binary, or saved by
// an older version) are loaded live from raw.githubusercontent.com instead.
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
  const MAX_SNAPSHOT = 1000000;      // characters stored per file
  const MAX_SNAPSHOT_TOTAL = 3000000; // characters stored per board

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
    const { pane, getToken, onSave, isWriter } = opts;
    const toast = opts.toast || (() => {});
    let current = [];
    let shownKey = '';
    const cache = new Map(); // raw url -> Promise<{text}|{error}>

    // ------------------------------------------------------------ read view
    function fetchFile(f) {
      if (typeof f.content === 'string') return Promise.resolve({ text: f.content, snapshot: true });
      const url = rawUrl(f);
      if (!cache.has(url)) {
        cache.set(url, fetch(url, { cache: 'no-store' }).then(async (res) => {
          if (res.status === 404) return { error: 'Not found. The file may have been moved, or the repository is private.' };
          if (!res.ok) return { error: `Could not load (HTTP ${res.status}).` };
          const text = await res.text();
          if (text.slice(0, 8000).includes('\u0000')) return { error: 'Binary file, not shown.' };
          return { text };
        }).catch(() => ({ error: 'This computer could not download the file from GitHub (a network filter may block it). ' +
          'Ask the input side to open the Files tab and click “⟳ Update from GitHub”, which stores the text in the board.' })));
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
        isWriter() ? h('button', { class: 'small', title: 'Fetch the latest text of every file and store it in the board', onclick: (ev) => updateSnapshots(ev.target) }, '⟳ Update from GitHub')
          : h('button', { class: 'small', onclick: () => reload() }, '⟳ Reload'),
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
          info.textContent = `${lines.toLocaleString()} lines` + (r.snapshot && f.fetchedAt
            ? ` · saved ${new Date(f.fetchedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : ' · live from GitHub');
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

    async function gh(path, raw) {
      const headers = { Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' };
      const tok = getToken && getToken();
      if (tok) headers.Authorization = 'Bearer ' + tok;
      const res = await fetch('https://api.github.com' + path, { headers, cache: 'no-store' });
      if (raw && res.ok) return res.text();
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
        const list = await withSnapshots([...selected.values()], (msg) => (ui.msg.textContent = msg));
        await onSave(list);
        dlg.close();
      } catch (e) {
        ui.msg.textContent = e.message;
      } finally { ui.save.disabled = false; }
    }

    // Fetch every file's text through the GitHub API (with the writer's token when there is one).
    async function withSnapshots(list, progress) {
      let total = 0;
      const out = [];
      const skipped = [];
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        const base = { repo: f.repo, ref: f.ref, path: f.path };
        progress(`Fetching ${i + 1} of ${list.length}: ${f.path}`);
        try {
          const text = await gh(`/repos/${f.repo}/contents/${encPath(f.path)}?ref=${encodeURIComponent(f.ref)}`, true);
          if (text.slice(0, 8000).includes('\u0000') || text.length > MAX_SNAPSHOT || total + text.length > MAX_SNAPSHOT_TOTAL) {
            skipped.push(f.path);
            out.push(base);
            continue;
          }
          total += text.length;
          out.push({ ...base, content: text, fetchedAt: Date.now() });
        } catch (e) {
          skipped.push(f.path);
          out.push(base);
        }
      }
      if (skipped.length) toast(`Not stored (too large, binary or unreadable), readers load these live: ${skipped.join(', ')}`, true);
      return out;
    }

    async function updateSnapshots(btn) {
      if (!current.length) return;
      btn.disabled = true;
      try {
        const list = await withSnapshots(current.map((f) => ({ repo: f.repo, ref: f.ref, path: f.path })), (msg) => (btn.textContent = msg.split(':')[0] + '…'));
        await onSave(list);
      } catch (e) {
        toast(e.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = '⟳ Update from GitHub';
      }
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
