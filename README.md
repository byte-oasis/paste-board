# 📋 Paste Board

A self-hosted online pasteboard. Type or paste on one computer, press **Save**, and every other computer that has the page open sees the content right away and can **Copy** it with one click.

- **One input side, everything else is read-only.** Only a browser unlocked with the *write key* can create, edit, rename or delete boards. Every other visitor can only read and copy. The server enforces this, not only the page.
- **Multiple boards.** The input side creates boards (＋ New), renames and deletes them. Every side switches between boards with the dropdown. Each board has its own link (`/#<board-id>`).
- **Markdown preview.** Set a board to *Markdown* and it is rendered (headings, lists, task lists, tables, code blocks, quotes, links, images). Readers can switch between **Preview** and **Raw**. Raw HTML is shown as text, never run.
- **Live.** Readers update automatically when the input side saves (Server-Sent Events). The green dot shows the live connection.
- No dependencies: Node.js 18 or newer only. Data is kept in `data/boards.json`.

## Run

```bash
npm start
```

Open `http://<server-ip>:3000` on every computer.

On first start, a random write key is created in `data/write-key.txt` and printed to the console. To choose your own key:

```bash
WRITE_KEY='choose-a-long-secret' PORT=3000 npm start
```

On the computer that should be the input side, click **🔒 Unlock writing** and enter the key. That browser remembers it. Click **Lock** to make it read-only again. All other computers stay read-only.

| Variable    | Default   | Meaning                                  |
|-------------|-----------|------------------------------------------|
| `PORT`      | `3000`    | HTTP port                                |
| `HOST`      | `0.0.0.0` | Listen address                           |
| `WRITE_KEY` | generated | Key that unlocks the input side          |
| `DATA_DIR`  | `./data`  | Where boards and the generated key live  |

**Copy on plain HTTP:** browsers only allow the modern clipboard API on HTTPS or `localhost`. On plain HTTP the page falls back to an older copy method, which works in current browsers. For use over the internet, put the server behind HTTPS (for example Caddy or nginx), because the write key is sent with each save.

## Shortcuts

- `Ctrl/⌘ + S`: save
- `Tab` in the editor: insert 4 spaces

## API

| Method & path                | Key needed | Description                    |
|------------------------------|-----------|---------------------------------|
| `GET /api/boards`            | no        | List boards                     |
| `GET /api/boards/:id`        | no        | Board with content              |
| `GET /api/boards/:id/raw`    | no        | Content as plain text           |
| `POST /api/boards`           | yes       | Create `{name, content?, format?}` |
| `PUT /api/boards/:id`        | yes       | Update `{content?, format?, name?}` |
| `DELETE /api/boards/:id`     | yes       | Delete (the last board is kept) |
| `GET /api/events`            | no        | Live updates (SSE)              |

Send the key in the `X-Write-Key` header. Example, reading a board from a terminal:

```bash
curl http://server:3000/api/boards/<id>/raw
```

## Test

```bash
npm test
```
