# Visual Nginx Manager (VNM) — Lean MVP

Connect to an existing Linux server over SSH, see what its Nginx is doing, and change it safely
without hand-editing config files.

What the MVP does:

- **Connect** with an SSH key or a password. VNM confirms the server's host key the first time and works out what it's allowed to do: root, sudo, sudo with a password, or read-only.
- **Read** the server's real Nginx configuration: websites, domains, proxy targets, static sites, redirects, SSL certificate paths and disabled sites. Each item links to its file and line.
- **Edit** in two ways: change a proxy target, or add a new reverse-proxy website.
- **Apply safely.** Every change is previewed as a diff, then backed up, validated (`nginx -t`), reloaded, checked and rolled back automatically if anything fails.
- **Undo** from the history page, through the same safe pipeline.

The full product plan is in [docs/PRD.md](docs/PRD.md). Section 0 describes this MVP.

---

## 1. Requirements

| What | Version | Check |
|---|---|---|
| Node.js | 22 or newer | `node --version` |
| npm | 10 or newer | `npm --version` |
| MongoDB | any recent version, running on `127.0.0.1:27017` | `mongosh --eval 'db.runCommand({ping:1})'` |
| A test server | Ubuntu 20.04+ or Debian 11+, with Nginx and SSH | only needed for step 4 |

Docker is **not** needed.

> Use a **non-production** server or VM for testing. VNM is careful, but it's still an MVP.

---

## 2. Install

```sh
cd nginx-manager
npm install
```

---

## 3. Try it without a server (demo mode)

Demo mode runs the whole app against a **simulated server**: a temp folder laid out like
`/etc/nginx`, with a fake `nginx` binary. It uses no SSH and touches nothing on your machine outside that temp folder.

```sh
npm run demo
```

Open **http://127.0.0.1:5173**, then:

1. Click **demo-server**, then **Test connection**. All four lines turn ✓ and discovery runs.
2. You'll see 5 websites, including `old.lab.test` (Disabled) and the Alerts panel.
3. Click **api.lab.test**, then **Change target**. Set the port to `4000`, then click **Preview change**.
   You'll see the one-line diff. Click **Apply change** and watch each safety step run.
4. Go back and click **+ Add website**. Use domain `shop.lab.test` and port `3000`, then preview and apply.
5. Open the **History** tab, click **Restore** on the new website, then apply. The file and its `sites-enabled` link are removed.
6. Open the **Files** tab to see any config file with line numbers.

Stop with `Ctrl+C`. The demo database (`vnm_demo`) is reset each time it starts.

> **Use `npm run dev`, not the demo, for your own servers.** Only `demo-server` is simulated; a server you add in demo mode connects for real, but it is deleted the next time the demo starts.

The "System" card shows your own machine's details in demo mode, because the simulated server runs locally.

---

## 4. Use it with your own server

### 4.1 Prepare a test VM (skip if you already have one)

On the VM (Ubuntu example):

```sh
sudo apt update && sudo apt install -y nginx curl
# A tiny backend app to proxy to:
nohup python3 -m http.server 3000 --bind 127.0.0.1 >/dev/null 2>&1 &
nohup python3 -m http.server 4000 --bind 127.0.0.1 >/dev/null 2>&1 &
```

To give VNM something to discover, add a site:

```sh
sudo tee /etc/nginx/sites-available/api.example.test.conf >/dev/null <<'EOF'
server {
    listen 80;
    server_name api.example.test;
    location / {
        proxy_pass http://127.0.0.1:3000;
    }
}
EOF
sudo ln -s ../sites-available/api.example.test.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

### 4.2 Start VNM

```sh
npm run dev
```

Open **http://127.0.0.1:5173**. The API runs on `127.0.0.1:5170`, and the web dev server forwards `/api` to it.

On first start VNM creates a master key at `~/.config/vnm/master.key`. It encrypts stored
credentials. **Back it up:** without it, saved server credentials can't be decrypted, and you'd have to add the servers again.

### 4.3 Connect

1. Click **+ Connect server**.
2. Fill in the host or IP, SSH port, username and one login method:
   - **SSH private key** (recommended): paste it or choose the file, e.g. `~/.ssh/id_ed25519`, not the `.pub` file. Add the passphrase if the key has one.
   - **Password**.
3. Click **Save and connect**. VNM shows the server's **host key fingerprint**. Check it against the server:
   ```sh
   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub     # run on the server
   ```
   If it matches, click **The fingerprint matches — trust it**.
4. The **Access** line shows what VNM can do:

   | Access | Meaning | What you can do |
   |---|---|---|
   | Root | logged in as root | everything |
   | sudo (no password) | user has `NOPASSWD` sudo | everything |
   | sudo (password) | sudo asks for a password | enter it in the box that appears. It's kept in memory only and forgotten when VNM restarts. For password logins, VNM tries the login password first. |
   | Read-only | no sudo | view only; discovery may be partial (config files and ports need root) |

5. Discovery runs automatically. Click **Refresh discovery** any time to re-read the server.

### 4.4 Make a change

- **Change a proxy target:** open a website, then click **Change target** on a route.
- **Add a website:** click **+ Add website** on the server page and enter the domain plus the backend host and port.
  VNM puts the file where your server already keeps sites:
  - `sites-available/<domain>.conf`, with a link in `sites-enabled/`, if the server uses that layout
  - otherwise `conf.d/<domain>.conf`

Every change shows a **preview** first: a summary, the files it touches, warnings (e.g. "nothing is listening on :4000") and a diff. Nothing happens until you click **Apply change**.

Check the result from your laptop:

```sh
curl -H 'Host: api.example.test' http://<server-ip>/
```

### 4.5 Undo

**History** tab, then **Restore** on an applied change. The restore is itself a new change, with its own preview and the full safety pipeline.

---

## 5. What happens when you click Apply

```
Lock server → Check for changes made outside VNM → Health baseline → Back up files
→ Write files (atomic) → Verify written configuration → nginx -t
→ Reload Nginx (verified: same master, new workers, no [emerg]) → Health checks → Done
```

- If `nginx -t` fails, the files are restored and Nginx is **not** reloaded.
- If the reload fails, or a website that worked before stops responding, VNM restores the files and reloads again, then re-checks.
- If a file was edited on the server after you opened the preview, nothing is written. Refresh and preview again.
- A backend that isn't running (502/504) is a **warning**, not a rollback, because it isn't Nginx's fault.

**What VNM leaves on your server:**
- the changed config files
- backups in `/var/lib/vnm/backups/<change-id>/` (the last 20 are kept)
- nothing else

Temporary upload files in `/tmp/vnm.*` are removed after each write.

**What VNM will not touch:** directives it doesn't fully understand. That includes shared snippets (`include snippets/…`), `if`, regex and nested locations, upstreams, `proxy_pass` with variables, and disabled sites. They're shown, marked "Partially managed" or "Read-only", and kept byte-for-byte.

---

## 6. Commands

| Command | What it does |
|---|---|
| `npm run demo` | Full app against a simulated server (no SSH) |
| `npm run dev` | API + web UI with hot reload, for real servers |
| `npm start` | Production build; the API serves the UI at http://127.0.0.1:5170 |
| `npm test` | All tests: parser, model, change planner, command safety, and the real pipeline on a fake host (needs local MongoDB) |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript, every package |
| `npm run build` | Build all packages |

## 7. Settings (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `VNM_MONGO_URL` | `mongodb://127.0.0.1:27017/vnm` | MongoDB connection |
| `VNM_PORT` | `5170` | API port |
| `VNM_HOST` | `127.0.0.1` | Listen address. VNM has no login yet, so keep it local. |
| `VNM_MASTER_KEY_FILE` | `~/.config/vnm/master.key` | Credential encryption key |
| `VNM_ALLOWED_HOSTS` | (none) | Extra Host header names to accept, comma-separated |
| `VNM_DEBUG` | (off) | Debug logging |

## 8. Project layout

```
packages/nginx/      Pure TypeScript: tokenizer, parser, include handling, website model,
                     change planner, semantic diff. No I/O; heavily tested.
apps/api/            Express + MongoDB + ssh2
  src/ssh/           SSH connection, host keys, sudo handling, command allowlist, shell scripts
  src/discovery.ts   Reads nginx -T and the config files from the server
  src/pipeline.ts    The safe apply pipeline (backup, write, test, reload, verify, rollback)
  src/routes.ts      HTTP API
  test/              Tests; test/fakehost/ is the simulated server used by tests and demo
apps/web/            React + Vite + Tailwind UI
lab/                 Optional Docker test server (for later)
docs/PRD.md          Product requirements (Section 0 = this MVP)
```

## 9. Troubleshooting

| Problem | Fix |
|---|---|
| `failed to start` … `ECONNREFUSED 127.0.0.1:27017` | MongoDB isn't running. Start it (e.g. `mongod --dbpath ~/mongo-data`). |
| Tests show "skipped" | Same: the pipeline tests need MongoDB. |
| "refused the connection on port 22" | Wrong SSH port, or sshd isn't running on the server. |
| "Authentication failed" | Wrong user or password, or the key isn't in the server's `~/.ssh/authorized_keys`. |
| "The key is encrypted: the passphrase is missing or wrong" | Enter the key's passphrase. |
| "Host key has changed — connection blocked" | The server was reinstalled, or something is intercepting the connection. Only if you know why, type the server name to trust the new key. |
| Discovery says "Reading the full configuration needs root" | The user has no sudo. Connect as a sudo user or root. |
| "Change target" is greyed out | Read-only access, or that route uses something VNM doesn't edit (the reason is shown next to it). |
| "Another change is in progress" | Wait for it to finish. A stuck lock expires after 10 minutes. |

## 10. Not in this MVP (planned, see docs/PRD.md)

Let's Encrypt / HTTPS setup, logs viewer, topology graph, application detection, a helper script
for least-privilege access, user accounts and login, and raw config editing.
