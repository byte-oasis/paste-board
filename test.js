'use strict';
// Smoke tests: node test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteboard-'));
process.env.WRITE_KEY = 'test-key';
const { server } = require('./server');
const md = require('./public/markdown.js');

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (p, o = {}) => fetch(base + p, o);
  const W = { 'Content-Type': 'application/json', 'X-Write-Key': 'test-key' };

  let boards = await (await req('/api/boards')).json();
  assert.strictEqual(boards.length, 1, 'default board exists');
  const id = boards[0].id;

  // read-only side cannot write
  let r = await req('/api/boards/' + id, { method: 'PUT', body: JSON.stringify({ content: 'x' }) });
  assert.strictEqual(r.status, 401);
  r = await req('/api/boards', { method: 'POST', headers: { 'X-Write-Key': 'wrong' }, body: '{"name":"a"}' });
  assert.strictEqual(r.status, 401);

  // writer can save; reader sees it
  r = await req('/api/boards/' + id, { method: 'PUT', headers: W, body: JSON.stringify({ content: '# Hi' }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(await (await req(`/api/boards/${id}/raw`)).text(), '# Hi');

  // repository files selected in write mode
  const files = [{ repo: 'byte-oasis/paste-board', ref: 'main', path: 'server.js' }];
  r = await req('/api/boards/' + id, { method: 'PUT', body: JSON.stringify({ files }) });
  assert.strictEqual(r.status, 401, 'reader cannot select files');
  r = await req('/api/boards/' + id, { method: 'PUT', headers: W, body: JSON.stringify({ files }) });
  assert.deepStrictEqual((await r.json()).files, files);
  assert.deepStrictEqual((await (await req('/api/boards/' + id)).json()).files, files, 'reader sees selection');
  const snap = [{ repo: 'byte-oasis/paste-board', ref: 'main', path: 'run.sh', content: '#!/bin/sh\necho hi\n', fetchedAt: 1 }];
  r = await req('/api/boards/' + id, { method: 'PUT', headers: W, body: JSON.stringify({ files: snap }) });
  assert.strictEqual((await (await req('/api/boards/' + id)).json()).files[0].content, snap[0].content, 'snapshot stored for readers');
  r = await req('/api/boards/' + id, { method: 'PUT', headers: W, body: JSON.stringify({ files: [{ ...snap[0], content: 'x'.repeat(1000001) }] }) });
  assert.strictEqual(r.status, 400, 'oversized snapshot rejected');
  r = await req('/api/boards/' + id, { method: 'PUT', headers: W, body: JSON.stringify({ files: [{ repo: 'bad repo', ref: 'x', path: 'y' }] }) });
  assert.strictEqual(r.status, 400, 'invalid file entry rejected');

  // create, rename, delete boards
  const nb = await (await req('/api/boards', { method: 'POST', headers: W, body: '{"name":"Work"}' })).json();
  assert.strictEqual(nb.name, 'Work');
  r = await req('/api/boards/' + nb.id, { method: 'PUT', headers: W, body: '{"name":"Work 2"}' });
  assert.strictEqual((await r.json()).name, 'Work 2');
  assert.strictEqual((await (await req('/api/boards')).json()).length, 2);
  assert.strictEqual((await req('/api/boards/' + nb.id, { method: 'DELETE', headers: W })).status, 200);
  assert.strictEqual((await req('/api/boards/' + id, { method: 'DELETE', headers: W })).status, 400, 'last board kept');

  // static + traversal
  assert.strictEqual((await req('/')).status, 200);
  assert.notStrictEqual((await req('/..%2fserver.js')).status, 200);

  // markdown
  assert.match(md('# T\n\n- a\n- [x] b\n\n```js\n<x>\n```'), /<h1>T<\/h1>[\s\S]*<li>a<\/li>[\s\S]*checked[\s\S]*&lt;x&gt;/);
  assert.ok(!md('<script>alert(1)</script>').includes('<script>'), 'html escaped');
  assert.ok(!md('[a](javascript:alert(1))').includes('javascript:'), 'js links blocked');
  assert.match(md('| a | b |\n|---|--:|\n| 1 | 2 |'), /<td style="text-align:right">2<\/td>/);

  console.log('All tests passed');
  server.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
