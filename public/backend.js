// Storage backends for Paste Board.
//
//  * "server": the bundled Node server (server.js). Write key, instant live updates (SSE).
//  * "github": static hosting such as GitHub Pages. Boards live in one JSON file on a
//    dedicated branch of the repository. The input side unlocks with a GitHub token that
//    can write the repository's contents; everyone else reads without any login.
//
// Both expose the same interface, used by app.js:
//   mode, setKey(key), checkKey(key) -> {ok, error?}, list(), get(id), create(data),
//   update(id, patch), remove(id), subscribe(handlers), refresh()
// Errors carry .status; 401 means "this side is read-only / key rejected".
(function (global) {
  'use strict';

  const err = (status, message) => Object.assign(new Error(message), { status });
  const summary = (b) => ({ id: b.id, name: b.name, format: b.format, updatedAt: b.updatedAt });
  const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (x) => x.toString(16).padStart(2, '0')).join('');

  // ------------------------------------------------------------------ server
  function ServerBackend() {
    let key = '';
    async function api(path, opts = {}) {
      const headers = { 'Content-Type': 'application/json' };
      if (key) headers['X-Write-Key'] = key;
      const res = await fetch(path, { ...opts, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw err(res.status, data.error || res.statusText);
      return data;
    }
    return {
      mode: 'server',
      pollSeconds: 0,
      setKey(k) { key = k || ''; },
      async checkKey(k) {
        const res = await fetch('/api/auth', { headers: { 'X-Write-Key': k } }).catch(() => null);
        return res && res.ok ? { ok: true } : { ok: false, error: 'Wrong key.' };
      },
      list: () => api('/api/boards'),
      get: (id) => api('/api/boards/' + encodeURIComponent(id)),
      create: (data) => api('/api/boards', { method: 'POST', body: JSON.stringify(data) }),
      update: (id, patch) => api('/api/boards/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(patch) }),
      remove: (id) => api('/api/boards/' + encodeURIComponent(id), { method: 'DELETE' }),
      refresh() {},
      subscribe(h) {
        const es = new EventSource('/api/events');
        es.onopen = () => h.onLive && h.onLive(true);
        es.onerror = () => h.onLive && h.onLive(false);
        es.addEventListener('boards', (ev) => h.onBoards(JSON.parse(ev.data)));
        es.addEventListener('board', (ev) => h.onBoard(JSON.parse(ev.data)));
        es.addEventListener('deleted', (ev) => h.onDeleted(JSON.parse(ev.data).id));
      },
    };
  }

  // ------------------------------------------------------------------ github
  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64decode(b64) {
    const bin = atob(b64.replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }

  function GitHubBackend(cfg) {
    const API = 'https://api.github.com';
    const repo = `${cfg.owner}/${cfg.repo}`;
    const branch = cfg.branch || 'pasteboard-data';
    const file = cfg.path || 'boards.json';
    const READER_POLL = 90; // seconds; unauthenticated API calls are limited to 60/hour per IP
    const WRITER_POLL = 10;

    let token = '';
    let db = null;          // { boards: [...] } or null when nothing is stored yet
    let fileSha = null;     // blob sha of boards.json (needed to update it)
    let commitSha = null;   // commit the current db was read from
    let loaded = null;      // promise of the first load
    let handlers = null;
    let lastPoll = 0;
    let pollTimer = null;

    async function gh(path, opts = {}, tok = token) {
      const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) };
      if (tok) headers.Authorization = 'Bearer ' + tok;
      if (opts.body) headers['Content-Type'] = 'application/json';
      const res = await fetch(API + path, { ...opts, headers, cache: 'no-store' });
      if (res.ok) return headers.Accept.includes('raw') ? res.text() : res.json();
      const data = await res.json().catch(() => ({}));
      if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
        const at = new Date(Number(res.headers.get('x-ratelimit-reset')) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        throw err(429, `GitHub rate limit reached; updates resume at ${at}.`);
      }
      if (res.status === 401) throw err(401, 'GitHub rejected the token.');
      if (res.status === 403 && opts.method && opts.method !== 'GET') throw err(401, 'This token is not allowed to write to ' + repo + '.');
      throw err(res.status, data.message || res.statusText);
    }

    // Fetch the latest boards.json. Returns true when it changed.
    async function load() {
      let ref;
      try {
        ref = await gh(`/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
      } catch (e) {
        if (e.status === 404) { const changed = db !== null; db = null; fileSha = null; commitSha = null; return changed; }
        throw e;
      }
      const sha = ref.object.sha;
      if (sha === commitSha) return false;

      let text;
      if (token) {
        const meta = await gh(`/repos/${repo}/contents/${file}?ref=${sha}`).catch((e) => { if (e.status === 404) return null; throw e; });
        if (!meta) { db = { boards: [] }; fileSha = null; commitSha = sha; return true; }
        fileSha = meta.sha;
        text = meta.encoding === 'base64' && meta.content
          ? b64decode(meta.content)
          : await gh(`/repos/${repo}/contents/${file}?ref=${sha}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
      } else {
        // A raw link pinned to a commit is always current and does not use the API quota.
        const res = await fetch(`https://raw.githubusercontent.com/${repo}/${sha}/${file}`, { cache: 'no-store' });
        if (res.status === 404) { db = { boards: [] }; commitSha = sha; return true; }
        if (!res.ok) throw err(res.status, 'Could not read boards from GitHub.');
        text = await res.text();
      }
      const parsed = JSON.parse(text);
      db = { boards: Array.isArray(parsed.boards) ? parsed.boards : [] };
      commitSha = sha;
      return true;
    }

    function ensureLoaded() {
      if (!loaded) loaded = load().catch((e) => { loaded = null; throw e; });
      return loaded;
    }

    // Create the data branch with a first boards.json (an orphan branch, so it never
    // touches the site's own code or triggers a redeploy).
    async function createBranch(json, message) {
      const tree = await gh(`/repos/${repo}/git/trees`, { method: 'POST', body: JSON.stringify({ tree: [{ path: file, mode: '100644', type: 'blob', content: json }] }) });
      const commit = await gh(`/repos/${repo}/git/commits`, { method: 'POST', body: JSON.stringify({ message, tree: tree.sha, parents: [] }) });
      await gh(`/repos/${repo}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: 'refs/heads/' + branch, sha: commit.sha }) });
      fileSha = tree.tree.find((t) => t.path === file).sha;
      commitSha = commit.sha;
    }

    // Apply `fn` to fresh data and commit it. Retries once if someone else wrote in between.
    async function mutate(fn, message) {
      if (!token) throw err(401, 'This side is read-only.');
      for (let attempt = 0; ; attempt++) {
        await load();
        const branchExists = db !== null;
        const next = { boards: JSON.parse(JSON.stringify(db ? db.boards : [])) };
        const result = fn(next);
        const json = JSON.stringify(next, null, 2) + '\n';
        try {
          if (!branchExists) {
            await createBranch(json, message);
          } else {
            const body = { message, content: b64encode(json), branch };
            if (fileSha) body.sha = fileSha;
            const res = await gh(`/repos/${repo}/contents/${file}`, { method: 'PUT', body: JSON.stringify(body) });
            fileSha = res.content.sha;
            commitSha = res.commit.sha;
          }
          db = next;
          return result;
        } catch (e) {
          if (attempt === 0 && (e.status === 409 || e.status === 422)) { commitSha = null; continue; }
          throw e;
        }
      }
    }

    function find(boards, id) {
      const b = boards.find((x) => x.id === id);
      if (!b) throw err(404, 'Board not found');
      return b;
    }
    const cleanFiles = (list) => {
      if (!Array.isArray(list) || list.length > 100) throw err(400, 'Up to 100 files per board');
      let total = 0;
      const out = list.map((f) => {
        if (!f || !/^[\w.-]+\/[\w.-]+$/.test(f.repo) || typeof f.ref !== 'string' || !f.ref || f.ref.length > 200 ||
            typeof f.path !== 'string' || !f.path || f.path.length > 1000) throw err(400, 'Invalid file entry');
        const entry = { repo: f.repo, ref: f.ref, path: f.path };
        if (f.content !== undefined) {
          if (typeof f.content !== 'string' || f.content.length > 1000000) throw err(400, 'File snapshot too large');
          total += f.content.length;
          entry.content = f.content;
          entry.fetchedAt = Number(f.fetchedAt) || Date.now();
        }
        return entry;
      });
      if (total > 3000000) throw err(400, 'File snapshots too large for one board');
      return out;
    };
    const cleanName = (n) => (typeof n === 'string' ? n.trim().slice(0, 80) : '');

    async function poll() {
      clearTimeout(pollTimer);
      if (!handlers) return;
      if (document.hidden) { schedule(); return; }
      lastPoll = Date.now();
      const before = db ? db.boards : [];
      try {
        const changed = await load();
        handlers.onLive && handlers.onLive(true);
        if (changed) {
          const after = db ? db.boards : [];
          handlers.onBoards(after.map(summary));
          for (const b of after) {
            const old = before.find((x) => x.id === b.id);
            if (!old || old.updatedAt !== b.updatedAt) handlers.onBoard({ ...b });
          }
          for (const old of before) if (!after.some((b) => b.id === old.id)) handlers.onDeleted(old.id);
        }
      } catch (e) {
        handlers.onLive && handlers.onLive(false, e.message);
      }
      schedule();
    }
    function schedule() {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(poll, (token ? WRITER_POLL : READER_POLL) * 1000);
    }

    return {
      mode: 'github',
      repo,
      get pollSeconds() { return token ? WRITER_POLL : READER_POLL; },
      setKey(k) { token = k || ''; commitSha = null; loaded = null; schedule(); },
      async checkKey(k) {
        try {
          const info = await gh(`/repos/${repo}`, {}, k);
          if (info.permissions && info.permissions.push === false) return { ok: false, error: 'Your account cannot write to ' + repo + '.' };
          return { ok: true };
        } catch (e) {
          return { ok: false, error: e.status === 404 ? 'This token cannot access ' + repo + '.' : e.message };
        }
      },
      async list() { await ensureLoaded(); return db ? db.boards.map(summary) : []; },
      async get(id) { await ensureLoaded(); return { ...find(db ? db.boards : [], id) }; },
      create(data) {
        const name = cleanName(data.name);
        if (!name) return Promise.reject(err(400, 'Board name required'));
        const now = Date.now();
        const b = { id: randomId(), name, content: typeof data.content === 'string' ? data.content : '',
          format: data.format === 'text' ? 'text' : 'markdown', createdAt: now, updatedAt: now };
        return mutate((d) => { d.boards.push(b); return { ...b }; }, `Create board "${name}"`);
      },
      update(id, patch) {
        return mutate((d) => {
          const b = find(d.boards, id);
          if (typeof patch.content === 'string') b.content = patch.content;
          if (patch.format === 'text' || patch.format === 'markdown') b.format = patch.format;
          if (patch.files !== undefined) b.files = cleanFiles(patch.files);
          if (patch.name !== undefined) {
            const name = cleanName(patch.name);
            if (!name) throw err(400, 'Board name cannot be empty');
            b.name = name;
          }
          b.updatedAt = Date.now();
          return { ...b };
        }, patch.files !== undefined ? `Select ${patch.files.length} repository file(s) for board ${id}`
          : `Update board "${patch.name !== undefined ? cleanName(patch.name) : id}"`);
      },
      remove(id) {
        return mutate((d) => {
          const b = find(d.boards, id);
          if (d.boards.length <= 1) throw err(400, 'Cannot delete the last board');
          d.boards = d.boards.filter((x) => x !== b);
          return { ok: true };
        }, `Delete board ${id}`);
      },
      refresh(manual) {
        // Automatic refreshes are throttled for readers so tab switching cannot burn the hourly API quota.
        if (token || Date.now() - lastPoll > (manual ? 3000 : 20000)) poll();
      },
      subscribe(h) {
        handlers = h;
        lastPoll = Date.now();
        h.onLive && h.onLive(true);
        schedule();
        document.addEventListener('visibilitychange', () => { if (!document.hidden) this.refresh(); });
      },
    };
  }

  // ------------------------------------------------------------------ pick one
  function create() {
    let cfg = global.PASTEBOARD_CONFIG || {};
    // On *.github.io without an explicit config, infer the repository from the URL.
    if (!cfg.backend && /\.github\.io$/i.test(location.hostname)) {
      const owner = location.hostname.split('.')[0];
      const first = location.pathname.split('/').filter(Boolean)[0];
      cfg = { backend: 'github', owner, repo: first || `${owner}.github.io` };
    }
    return cfg.backend === 'github' ? GitHubBackend(cfg) : ServerBackend();
  }

  global.PasteBackend = { create };
})(window);
