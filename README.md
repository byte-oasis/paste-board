# 📋 Paste Board

A self-hosted online pasteboard. Type or paste on one computer, press **Save**, and every other computer that has the page open sees the content right away and can **Copy** it with one click.

- **One input side, everything else is read-only.** Only a browser unlocked with the *write key* can create, edit, rename or delete boards. Every other visitor can only read and copy. The server enforces this, not only the page.
- **Multiple boards.** The input side creates boards (＋ New), renames and deletes them. Every side switches between boards with the dropdown. Each board has its own link (`/#<board-id>`).
- **Markdown preview.** Set a board to *Markdown* and it is rendered (headings, lists, task lists, tables, code blocks, quotes, links, images). Readers can switch between **Preview** and **Raw**. Raw HTML is shown as text, never run.
- **Live.** Readers update automatically when the input side saves. The green dot shows the connection.
- **Repository scripts.** On the input side, **📁 Scripts** opens a picker for any GitHub repository (this one by default). Tick the scripts you want. Readers then see them in the board's **Files** tab, loaded from GitHub and shown as plain text, never run, with a copy button per file and **Copy all**. Each board has its own selection. When you save the selection, the input side fetches each file's text and stores it in the board, so readers never contact GitHub themselves. That works on networks that block script downloads from GitHub, and for private repositories the token can read. The stored text is a copy: after changing a script, click **⟳ Update from GitHub** in the Files tab. Limits are 1 MB per file and 3 MB per board; files over that, and binary files, are loaded live from GitHub instead.
- **Two ways to host:** on **GitHub Pages** with no server (boards are stored in this repository), or with the bundled **Node server** (no dependencies, Node.js 18+).

## Use it on GitHub Pages (no server)

The workflow in `.github/workflows/deploy-pages.yml` publishes the app to GitHub Pages on every push to the default branch. GitHub Pages cannot run the Node server, so the deployed page keeps boards in this repository instead: one file, `boards.json`, on a separate `pasteboard-data` branch. Saving there does not redeploy the site.

1. In the repository go to **Settings → Pages** and set **Source** to **GitHub Actions** (once).
2. Open the site, for example `https://<owner>.github.io/paste-board/`.
3. On the input computer, create a **fine-grained personal access token**: [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new). Under *Repository access* choose **Only select repositories** and pick this repository. Under *Permissions → Contents* choose **Read and write**.
4. Click **🔒 Unlock writing** and paste the token. The browser keeps it and sends it only to GitHub. The first unlock creates the data branch and a `Default` board.

Every other computer just opens the page: no login, read-only.

- **Updates:** readers check for changes every 90 seconds, whenever you switch back to the tab, and when you click **⟳ Refresh**. GitHub allows 60 anonymous API calls an hour per IP address, which is why readers don't check more often. The input side checks every 10 seconds.
- **Privacy:** the repository is public, so anyone can read the boards, both through the page and on the `pasteboard-data` branch. Don't paste secrets. Each save is a commit, so the branch also keeps the history.

## Run your own server

Instead of GitHub Pages you can run the bundled Node server. It gives instant updates and uses a write key instead of a GitHub token. `public/config.js` selects the server by default; the Pages workflow switches it to GitHub storage.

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
