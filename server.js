'use strict';
// Paste Board server — zero dependencies (Node >= 18).
//
// Model: one "writer" side, every other side is read-only.
//   * Anyone can list boards and read their content.
//   * Creating, saving, renaming and deleting boards requires the write key
//     (env WRITE_KEY). If WRITE_KEY is not set, a random key is generated on
//     first start and saved to data/write-key.txt (and printed to the console).
//   * Readers get live updates through Server-Sent Events.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'boards.json');
const KEY_FILE = path.join(DATA_DIR, 'write-key.txt');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 10 * 1024 * 1024; // 10 MiB per request (board text plus stored script snapshots)

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- write key ----------
let WRITE_KEY = process.env.WRITE_KEY;
if (!WRITE_KEY) {
  if (fs.existsSync(KEY_FILE)) {
    WRITE_KEY = fs.readFileSync(KEY_FILE, 'utf8').trim();
  } else {
    WRITE_KEY = crypto.randomBytes(9).toString('base64url');
    fs.writeFileSync(KEY_FILE, WRITE_KEY + '\n', { mode: 0o600 });
  }
}

function keyOk(given) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(WRITE_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- storage ----------
let db = { boards: [] };
if (fs.existsSync(DB_FILE)) {
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) {
    console.error('Could not parse', DB_FILE, '- starting empty:', e.message);
  }
}
if (!Array.isArray(db.boards)) db.boards = [];
if (db.boards.length === 0) {
  db.boards.push(newBoard('Default'));
  persist();
}

function newBoard(name) {
  const now = Date.now();
  return { id: crypto.randomBytes(5).toString('hex'), name, content: '', format: 'markdown', createdAt: now, updatedAt: now };
}

function persist() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

const summary = (b) => ({ id: b.id, name: b.name, format: b.format, updatedAt: b.updatedAt });
const findBoard = (id) => db.boards.find((b) => b.id === id);

// Repository files picked in write mode: [{ repo: 'owner/name', ref, path }]
function cleanFiles(list) {
  if (!Array.isArray(list) || list.length > 100) return null;
  const out = [];
  let total = 0;
  for (const f of list) {
    if (!f || typeof f.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(f.repo)) return null;
    if (typeof f.ref !== 'string' || !f.ref || f.ref.length > 200) return null;
    if (typeof f.path !== 'string' || !f.path || f.path.length > 1000) return null;
    const entry = { repo: f.repo, ref: f.ref, path: f.path };
    // Optional snapshot of the file's text, stored so readers don't need to reach GitHub
    if (f.content !== undefined) {
      if (typeof f.content !== 'string' || f.content.length > 1000000) return null;
      total += f.content.length;
      entry.content = f.content;
      entry.fetchedAt = Number(f.fetchedAt) || Date.now();
    }
    out.push(entry);
  }
  return total > 3000000 ? null : out;
}

function cleanName(n) {
  if (typeof n !== 'string') return null;
  n = n.trim().slice(0, 80);
  return n || null;
}

// ---------- live updates (SSE) ----------
const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000).unref();

// ---------- http helpers ----------
function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Payload too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// ---------- routes ----------
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;
  const authed = keyOk(req.headers['x-write-key']);
  const requireKey = () => { if (!authed) { send(res, 401, { error: 'Write key required. This side is read-only.' }); return false; } return true; };

  // GET /api/auth  -> check a key
  if (parts[1] === 'auth' && method === 'GET') return send(res, authed ? 200 : 401, { writer: authed });

  // GET /api/events -> SSE stream
  if (parts[1] === 'events' && method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (parts[1] !== 'boards') return send(res, 404, { error: 'Not found' });
  const id = parts[2];

  // /api/boards
  if (!id) {
    if (method === 'GET') return send(res, 200, db.boards.map(summary));
    if (method === 'POST') {
      if (!requireKey()) return;
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!name) return send(res, 400, { error: 'Board name required' });
      const b = newBoard(name);
      if (typeof body.content === 'string') b.content = body.content;
      if (body.format === 'text' || body.format === 'markdown') b.format = body.format;
      db.boards.push(b);
      persist();
      broadcast('boards', db.boards.map(summary));
      return send(res, 201, b);
    }
    return send(res, 405, { error: 'Method not allowed' });
  }

  const board = findBoard(id);
  if (!board) return send(res, 404, { error: 'Board not found' });

  // /api/boards/:id/raw -> plain text (handy for curl)
  if (parts[3] === 'raw' && method === 'GET') return send(res, 200, board.content);

  if (method === 'GET') return send(res, 200, board);

  if (method === 'PUT') {
    if (!requireKey()) return;
    const body = await readJson(req);
    if (typeof body.content === 'string') board.content = body.content;
    if (body.format === 'text' || body.format === 'markdown') board.format = body.format;
    if (body.files !== undefined) {
      const files = cleanFiles(body.files);
      if (!files) return send(res, 400, { error: 'Invalid files list (up to 100 entries of {repo, ref, path})' });
      board.files = files;
    }
    if (body.name !== undefined) {
      const name = cleanName(body.name);
      if (!name) return send(res, 400, { error: 'Board name cannot be empty' });
      board.name = name;
    }
    board.updatedAt = Date.now();
    persist();
    broadcast('board', board);
    broadcast('boards', db.boards.map(summary));
    return send(res, 200, board);
  }

  if (method === 'DELETE') {
    if (!requireKey()) return;
    if (db.boards.length <= 1) return send(res, 400, { error: 'Cannot delete the last board' });
    db.boards = db.boards.filter((b) => b.id !== id);
    persist();
    broadcast('deleted', { id });
    broadcast('boards', db.boards.map(summary));
    return send(res, 200, { ok: true });
  }

  return send(res, 405, { error: 'Method not allowed' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    if (!res.headersSent) send(res, e.status || 500, { error: e.message || 'Server error' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Paste Board running on http://${HOST}:${PORT}`);
    if (!process.env.WRITE_KEY) console.log(`Write key (from ${KEY_FILE}): ${WRITE_KEY}`);
    else console.log('Write key taken from WRITE_KEY environment variable.');
  });
}

module.exports = { server };
