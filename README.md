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
| A test server | Ubuntu 20.04+ or Debian 11+, with Nginx and SSH | see step 3.1 |

Docker is **not** needed.

> Use a **non-production** server or VM for testing. VNM is careful, but it's still an MVP.

---

## 2. Install

```sh
cd nginx-manager
npm install
```

---

## 3. Use it with your own server

### 3.1 Prepare a test VM (skip if you already have one)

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

### 3.2 Start VNM

```sh
npm run dev
```

Open **http://127.0.0.1:5173**. The API runs on `127.0.0.1:5170`, and the web dev server forwards `/api` to it.

On first start VNM creates a master key at `~/.config/vnm/master.key`. It encrypts stored
credentials. **Back it up:** without it, saved server credentials can't be decrypted, and you'd have to add the servers again.

**Accounts.** The first account created on the **Sign up** page becomes the **Admin**. Anyone can sign up afterwards and
gets the **User** role with **no servers**: an admin gives access under **Administration → Users** (per user) or
**Administration → Servers → Manage access** (per server).

| Role | Can |
|---|---|
| Admin | Everything: every server, high-risk changes (shared/global config, stopping Nginx), adding/editing/removing servers, users, roles, audit log |
| User | Only assigned servers: view everything there, apply low- and medium-risk changes. A high-risk preview says "An administrator has to apply this" |

The API enforces all of this (a server you're not assigned to answers "not found"). Deactivating a user or removing
their access takes effect on their next request. Sessions end after 12 hours without use and after 7 days at most.
**Administration → Audit log** shows logins, role and access changes, server changes and every applied change, with who did it.

### 3.3 Connect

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

### 3.4 Make a change

- **Change a proxy target:** open a website, then click **Change target** on a route.
- **Remove a route:** click **Remove** next to it (simple routes in the site's own file only).
- **Disable / enable a website:** removes or recreates its `sites-enabled` link; the file stays in `sites-available`.
- **Delete a website:** removes its file and link after a backup. You type the domain to confirm.
- **Enable HTTPS:** on an HTTP-only website, click **🔒 Enable HTTPS**:
  - **Let's Encrypt** (free, automatic): every domain must point to the server and `certbot` must be installed (`sudo apt install certbot`). VNM adds a challenge location, runs `certbot certonly --webroot`, then switches the site to HTTPS. Renewals reload Nginx automatically.
  - **Your own certificate**: paste the certificate (plus intermediates) and the private key. VNM checks that they match and are valid before sending anything. The key is stored on the server with mode 0600, in the folder the server already uses for certificates (e.g. `/etc/nginx/ssl`, else `/etc/ssl/vnm`), and removed from VNM's database once written. An unapplied preview with a key expires after an hour.
  - Validation problems are explained in plain words; click **Show technical details** for the raw details. Intermediate certificates can go in the optional **CA / chain** field.
  - **A .pfx / .p12 file**: choose the file and type its password. VNM converts it to PEM itself; the password is never stored.
  - **A certificate already on this server**: pick one from the list (for example a wildcard another site uses). Nothing is uploaded, and VNM takes the matching key path from the existing configuration. Only certificates whose names cover the site can be picked (✓/✕ per name).
  - Tick **Redirect HTTP → HTTPS** to send all visitors to HTTPS.
  - Works for websites made of several server blocks, and for sites on ports other than 80. Let's Encrypt still needs port 80.
- **Renew now** (Let's Encrypt certificates): on the *Certificates* page, or in *Manage certificate*. certbot normally renews on its own; the page shows when its timer next runs, or how to turn it on if no renewal was found.
- Before asking Let's Encrypt, VNM checks certbot, port 80, DNS and duplicate server blocks, and tells you what to fix. If certbot still fails, the message says why in plain words (DNS, firewall, another server answering, rate limit).
- **Manage certificate** (e.g. renewing a purchased certificate, or switching it to Let's Encrypt): on a website that already has HTTPS, click **🔒 Manage certificate**, or **Manage…** next to the site on the *Certificates* page. VNM first shows its HTTPS analysis (blocks, redirect, current certificate, where it came from, who else uses it), then the options that work. Upload the new PEM or .pfx, or pick a certificate already on the server. Certificates managed by another tool (acme.sh, a hosting panel) are marked *External management detected*; replacing one asks you to confirm first. Only the certificate lines change; the old files stay on disk, and History can undo it. The review shows the current and the new certificate side by side. After the reload VNM checks that Nginx really serves the new certificate; if not, it restores the previous one and says "New certificate was NOT activated".
  - The **Backend protocol** field in *Change target* is how Nginx talks to your app. It is not the website's HTTPS.
- **Nginx controls** (on the Nginx card): **Reload**, **Restart**, **Stop**, **Start**. `nginx -t` runs first; Restart and Stop need the server name typed, because they interrupt every site.
- **Add a website:** click **+ Add website** on the server page and enter the domain plus the backend host and port.
  VNM puts the file where your server already keeps sites:
  - `sites-available/<domain>.conf`, with a link in `sites-enabled/`, if the server uses that layout
  - otherwise `conf.d/<domain>.conf`

Every change shows a **preview** first: a summary, the files it touches, warnings (e.g. "nothing is listening on :4000") and a diff. Nothing happens until you click **Apply change**.

Check the result from your laptop:

```sh
curl -H 'Host: api.example.test' http://<server-ip>/
```

### 3.5 Certificates, logs and read-only servers

- **Certificates** (sidebar): each certificate your sites use, with names, issuer, expiry (days left), renewal (e.g. "certbot (systemd timer)") and which sites it covers. Certificates expiring within 30 days also appear on the Overview and in the Websites list. VNM never reads private keys.
- **Logs** (sidebar): pick an access or error log, then:
  - **Recent:** the last 200/1,000/5,000 lines, with search (done on the server) and the previous rotated file (`.1`).
  - **Live:** new lines as they arrive, with pause and clear.
  - Filter by status (2xx–5xx), error level or time; **Download** gives the last 10 MB.
- **Read-only servers:** if VNM sees that Nginx is managed by Docker, a hosting panel (cPanel, Plesk, CloudPanel, aaPanel, …) or another tool ("do not edit" comments), it shows a banner and refuses changes. It still shows the configuration, certificates and logs.

### 3.6 Undo

**History** tab, then **Restore** on an applied change. The restore is itself a new change, with its own preview and the full safety pipeline.

---

## 4. What happens when you click Apply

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

## 5. Commands

| Command | What it does |
|---|---|
| `npm run dev` | API + web UI with hot reload, for real servers |
| `npm start` | Production build; the API serves the UI at http://127.0.0.1:5170 |
| `npm test` | Unit tests: parser, website model, change planner, config-injection checks, command safety, encryption and log redaction |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript, every package |
| `npm run build` | Build all packages |

## 6. Settings (environment variables)

Put them in env files at the repo root, copied from `.env.example`: `.env` is loaded by `npm run dev`, `.env.prod` by `npm start`. Both are gitignored. Variables already set in your shell win over the files. Paths must be absolute (`~` is not expanded).

| Variable | Default | Purpose |
|---|---|---|
| `VNM_MONGO_URL` | `mongodb://127.0.0.1:27017/vnm` | MongoDB connection |
| `VNM_PORT` | `5170` | API port |
| `VNM_HOST` | `127.0.0.1` | Listen address. Anything but local needs HTTPS in front (passwords and cookies). |
| `VNM_MASTER_KEY_FILE` | `~/.config/vnm/master.key` | Credential encryption key |
| `VNM_ALLOWED_HOSTS` | (none) | Extra Host header names to accept, comma-separated |
| `VNM_SESSION_IDLE_HOURS` | `12` | Session ends after this long without use |
| `VNM_SESSION_MAX_DAYS` | `7` | Session ends this long after login at the latest |
| `VNM_COOKIE_SECURE` | (auto) | `1` = Secure cookie always, `0` = never; unset = when the request is HTTPS |
| `VNM_TRUST_PROXY` | (off) | Behind a reverse proxy (e.g. `1` or `loopback`): trust its X-Forwarded-For/Proto |
| `VNM_CERT_ALERT_DAYS` | `30,14,7` | Certificate expiry alert thresholds |
| `VNM_SSL_DIR` | (server convention) | Force the folder for uploaded certificates |
| `VNM_DEBUG` | (off) | Debug logging |

## 7. Project layout

```
packages/nginx/      Pure TypeScript: tokenizer, parser, include handling, website model,
                     change planner, semantic diff. No I/O; tests use sample configs in test/fixtures/.
apps/api/            Express + MongoDB + ssh2
  src/ssh/           SSH connection, host keys, sudo handling, command allowlist, shell scripts
  src/discovery.ts   Reads nginx -T and the config files from the server
  src/pipeline.ts    The safe apply pipeline (backup, write, test, reload, verify, rollback)
  src/routes.ts      HTTP API
  test/              Unit tests (command building, secrets)
apps/web/            React + Vite + Tailwind UI
docs/PRD.md          Product requirements (Section 0 = this MVP)
```

## 8. Troubleshooting

| Problem | Fix |
|---|---|
| `failed to start` … `ECONNREFUSED 127.0.0.1:27017` | MongoDB isn't running. Start it (e.g. `mongod --dbpath ~/mongo-data`). |
| "refused the connection on port 22" | Wrong SSH port, or sshd isn't running on the server. |
| "Authentication failed" | Wrong user or password, or the key isn't in the server's `~/.ssh/authorized_keys`. |
| "The key is encrypted: the passphrase is missing or wrong" | Enter the key's passphrase. |
| "Host key has changed — connection blocked" | The server was reinstalled, or something is intercepting the connection. Only if you know why, type the server name to trust the new key. |
| Discovery says "Reading the full configuration needs root" | The user has no sudo. Connect as a sudo user or root. |
| "Change target" is greyed out | Read-only access, or that route uses something VNM doesn't edit (the reason is shown next to it). |
| "Another change is in progress" | Wait for it to finish. A stuck lock expires after 10 minutes. |

## 9. Not in this MVP (planned, see docs/PRD.md)

Let's Encrypt wildcard certificates (DNS challenge), topology graph, application detection, a helper script
for least-privilege access, raw config editing, and adding new routes to an existing website.

## 10. Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and please report security
issues privately ([SECURITY.md](SECURITY.md)). Everyone who takes part follows the
[code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
