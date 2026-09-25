# Product Requirements Document (PRD)

## Visual Nginx Manager (VNM)

| Field | Value |
|---|---|
| Product | Visual Nginx Manager (working name; slug `vnm`) |
| Document status | Baseline for development |
| Version | 1.11 |
| Date | 25 Sep 2026 |
| Owner | Vishnu Tripathi (Product Owner) |
| Delivery method | Agile / Scrum, 1-week sprints (Section 16) |
| Build approach | AI-assisted development with Claude Code (Section 17) |

### How to read this document

- Sections 1–9 explain **why** and **what**.
- Sections 10–15 are the **requirements** the system must meet.
- Section 16 is the **agile delivery plan**: epics, user stories, acceptance criteria, sprints.
- Section 17 explains **how to build it with Claude**.
- Requirement IDs (`FR-…`, `NFR-…`, `US-…`) are stable. Reference them in commits, tests and pull requests.

### Changelog

| Version | Date | Changes |
|---|---|---|
| 1.0 | 25 Sep 2026 | Baseline |
| 1.1 | 25 Sep 2026 | Review fixes. **Spec:** parse from on-disk bytes, not `nginx -T` (FR-402). Detect config that was never reloaded (FR-410). Rules for includes inside blocks and for inheritance (10.6.2). Looser Website grouping (FR-801). ACME challenge location, renewal deploy hook and compound changes (FR-903, FR-906). Pipeline redrawn with a health baseline, a second drift check and a G4 failure branch (10.11). Health-check rules relaxed to avoid false rollbacks (FR-1108). Helper split into read and write sets, with new read subcommands, fixed `write-config` scope and a sudo/root execution path (11.3). Master key file is the default (11.5). **Plan:** US-303 and US-106 split; US-704 moved to Read; new stories TS-07, US-108, US-109, US-312, US-313, US-406, US-407, US-511, US-705; every sprint ≤ 20 points; buffer sprint before R3; roadmap moved to R4 after S16; risks R-9 to R-12 added. |
| 1.2 | 25 Sep 2026 | New **FR-804 Domain DNS check**: when adding a website, show whether the domain's A/AAAA records point to this server, and which nameservers (and provider) manage its DNS, including self-hosted DNS on the VPS. Read-only; clarifies the "DNS management" non-goal (7.2). FR-902 now reuses FR-804. Added to Lean MVP scope (0.2). |
| 1.3 | 25 Sep 2026 | Operator decision: **Stop and Start Nginx** are now offered (FR-1302), with typed confirmation for Stop and Restart; `nginx -t` runs before anything that loads config. **Whole-file website actions** (FR-805): enable, disable and delete work on Partially managed websites too, because they add or remove whole files or links and never edit lines. **Remove route** added to the Lean MVP. Stopping Nginx removed from the non-goals (7.2). |
| 1.4 | 25 Sep 2026 | **HTTPS in the Lean MVP**: Let's Encrypt as a 3-step compound change (FR-903/906) and **own certificate upload** (new FR-907). New change status "partially applied". Backend protocol in "Change target" relabelled so it is not confused with website HTTPS. |
| 1.5 | 25 Sep 2026 | Milestone 3 (read-only): **environment detection** (FR-404: native / Docker / hosting panel / "do not edit" owner; writes refused server-side), **certificates** (FR-408/409, US-704: metadata, coverage, renewal, expiry alerts at ≤30/14/3 days) and the **logs viewer** (FR-1201–1203: per-site sources, parsed formats, search, rotated file, 10 MB download, live tail). Engine from Milestone 1 (effective values, facts diff, impact, risk, 39-case corpus). |
| 1.6 | 25 Sep 2026 | **Own certificates completed** (FR-907): replace the certificate of a site that already has HTTPS (renewals), reuse a certificate already on the server (key path taken only from the configuration), upload a password-protected **.pfx/.p12**. HTTPS scope widened to websites with several server blocks and any TCP port (Let's Encrypt still needs port 80). |
| 1.7 | 25 Sep 2026 | Certificate management, step 1: **certificate source** (Let's Encrypt / uploaded with VNM / installed on the server / externally managed by acme.sh or a panel), per-certificate **external management** (inspect only; replacing needs explicit consent), an **HTTPS analysis** of each website, and one **Manage certificate** entry point (FR-907). |
| 1.8 | 25 Sep 2026 | Certificate management, step 2: plain-language validation errors with **technical details**, a separate **CA/chain** field, reuse of a server certificate **blocked** unless its names cover the site (per-name coverage, wildcard rules), a **Current → New** certificate review, and a post-reload **served-certificate check** (TLS + SNI fingerprint) that rolls back with "New certificate was NOT activated". |
| 1.9 | 25 Sep 2026 | Certificate management, step 3 (Let's Encrypt): **pre-checks** (certbot, something on port 80, no duplicate port-80 blocks for a name, DNS, port-80 reachability from the VNM host as a warning), **plain-language certbot failures**, **replace an existing certificate with Let's Encrypt** (a server-level redirect moves into `location /` so challenges are reachable), **Renew now** (`certonly --webroot --force-renewal`, reload, served-certificate check), next renewal time and renewal set-up guidance. |
| 1.10 | 25 Sep 2026 | Certificate management, step 4: uploaded certificates follow the **server's own storage convention** (e.g. `/etc/nginx/ssl`), VNM's layout recognised anywhere; an upload identical to a certificate already on the server **reuses it** instead of copying; **configurable alert thresholds** (default 30/14/7 days, was 30/14/3); the encrypted uploaded key is **removed from the change record** once written, cancelled, or after an unapplied preview expires (1 hour). |
| 1.11 | 26 Sep 2026 | **Accounts, roles, server access, admin panel, audit log** (FR-1601–1606): open signup (first account = admin), scrypt passwords, cookie sessions with idle/absolute expiry, login throttling, permission-based roles, per-server assignments enforced on every API route (404 for unassigned servers), risk-based Apply permission, admin dashboard/users/servers/roles/audit/settings pages. |

---

# 0. Lean MVP (build first)

Before the full plan in Section 16, we build a small **working MVP** that proves the core loop on a real server: connect → read → safely edit. The rest of this document stays the long-term plan.

## 0.1 Stack changes

| Decision | Full PRD | Lean MVP |
|---|---|---|
| D4 | Next.js + Fastify, pnpm | **React (Vite) + Node/Express**, TypeScript strict, npm workspaces |
| D6 | SQLite (Drizzle) | **MongoDB (Mongoose)**, local `mongod` |
| D1 / NFR-602 | Docker Compose | **No Docker at first**: `npm run dev` on the operator's machine; Docker comes later |
| D5 | Full lossless CST + serializer | **Span-preserving parser**: every token keeps its source offsets, and edits splice text into the original file, so bytes outside an edit are unchanged by construction (G1/G3). A full CST can replace it later behind the same API. |
| Test servers | Docker fixture lab | Unit tests use sample config fixtures; manual testing on a **non-production VM the operator owns**. The fixture lab comes later. |

## 0.2 Scope

**In:**
- Add, edit and delete servers.
- SSH auth by private key (file or paste, optional passphrase) or password.
- Host key trust on first use.
- Privilege detected per server: **root**, **sudo without password**, **sudo with password** (entered per session, kept in memory only) or **read-only**.
- Discovery of Nginx status, version, config files (exact bytes), websites, routes, proxy targets, static roots, redirects, SSL paths and disabled sites.
- Website list and detail; raw file view.
- Safe edits: **change a proxy target**, **create a reverse-proxy website**. Both go through: drift check → preview diff → lock → backup → atomic write → verify on-disk result → `nginx -t` → reload → verify → health check → rollback on any failure.
- **Domain DNS check (FR-804)** when creating a website: does the domain point to this VPS, and which nameservers manage it.
- **Website and route actions:** enable, disable, delete a website (whole files/links only, FR-805); remove a route.
- **Nginx controls:** reload, restart, start, stop (FR-1301/1302).
- **Enable HTTPS** on an HTTP-only website: Let's Encrypt, fully automatic (FR-902/903/906), or the operator's own certificate (FR-907); optional HTTP → HTTPS redirect.
- **Replace certificate** on a website that already has HTTPS (FR-907): upload PEM or .pfx/.p12, or pick a certificate already on the server.
- Audit history with restore.
- **Environment detection (FR-404):** Docker- or panel-managed Nginx, or files marked "do not edit", make VNM read-only on that server. Enforced when a change is created and again at Apply.
- **Certificates (FR-408/409, US-704):** every certificate the configuration uses, with names, issuer, validity, renewal method and site coverage. Expiry alerts at ≤ 30, ≤ 14 and ≤ 7 days by default (configurable, `VNM_CERT_ALERT_DAYS`). Private keys are never read.
- **Logs (FR-1201–1203):** access and error logs per site, parsed with the configured `log_format`; server-side fixed-string search; previous rotated file; download (last 10 MB); live tail (at most 3 per server, 30 minutes each). Only files the configuration writes to can be opened.

- **Accounts, roles and server access (FR-1601–1606, new in 1.11):**
  - **FR-1601 Accounts.** Open signup (name, email, password ≥ 10 characters); the first account becomes Admin, later ones User with no servers. Login with a generic error for wrong email or password, throttled after 10 failures per 15 minutes. Logout ends the session immediately. Passwords hashed with scrypt (node:crypto; a noted deviation from Argon2id, no native dependency).
  - **FR-1602 Sessions.** Random 256-bit token in an HttpOnly, SameSite=Strict cookie (Secure over HTTPS); only its SHA-256 is stored. Idle expiry 12 h (sliding), absolute 7 days. Password change ends the user's other sessions; deactivation ends all.
  - **FR-1603 Roles.** A role is a set of permissions (`servers.view`, `changes.low/medium/high`, `servers.all`, `servers.manage`, `users.manage`, `audit.view`). Admin: all. User: view + low/medium changes on assigned servers. New roles are one table entry. Users cannot change their own role, status or email; at least one active admin always remains.
  - **FR-1604 Server access.** A User ↔ Server assignment (assigned at/by). Every server-scoped API request, and every change by id, verifies access; unassigned servers answer 404 exactly like missing ones (no enumeration). Removing access applies on the next request. Disabled servers refuse work for everyone.
  - **FR-1605 Apply permission.** Applying a change needs the permission for its risk (Nginx stop = high, start/restart = medium, reload = low); checked at Apply. Previews say when an administrator has to apply.
  - **FR-1606 Admin panel and audit.** Dashboard (users by role/status, signed in now, servers by last connection, recent sign-ups, recent activity), users (search, filter, role, (de)activate, delete with typed confirmation, server access), servers (access, disable, connection), roles & permissions (read-only matrix), audit log (filters, paging), system settings (read-only, with the environment variables). Audited: sign-up, login, failed login (email only), logout, password change, role/status/delete, access granted/removed, server add/edit/disable/remove, change applied and its outcome, with the user who did it. Changes record who previewed and who applied them.

**Out (later, per Sections 10–16):** helper script, topology graph, app detection, file-walk mode, Advanced Mode editing.

## 0.3 Non-negotiable even in the MVP
- Never reload Nginx when `nginx -t` fails.
- Every change is backed up and can be rolled back.
- Remote commands come from fixed templates; user input is only an argument, validated and quoted; file contents travel on stdin.
- Credentials are encrypted at rest and never returned by the API or logged.
- Directives from shared snippets, regex/nested locations, variable targets and upstreams are shown but not edited.

---

# 1. Product Overview

Visual Nginx Manager is a web-based control interface that lets developers, system administrators and non-DevOps users connect to an **existing Linux server/VPS**, inspect its current infrastructure and Nginx configuration, visualize the discovered setup, and safely modify Nginx configuration through a graphical interface.

The product is designed around **existing servers**. It does not require users to provision a new server or migrate applications into a new platform.

After connecting a VPS over SSH and allowing read-only discovery, a user should immediately understand:

- what Nginx is doing and whether it is healthy
- which domains are configured
- which applications, ports or directories each domain is routed to
- which ports are in use
- which SSL certificates are configured, and when they expire
- which redirects exist
- which configuration files are involved
- what can safely be changed, and what cannot

The MVP focuses exclusively on **Nginx configuration management**.

The product is built in three stages, each usable on its own:

```text
Stage 1  CONNECT   Securely connect to an existing VPS
Stage 2  READ      Discover and understand Nginx, whatever its configuration layout
Stage 3  EDIT      Safely change Nginx configuration with backup, validation and rollback
```

---

# 2. Problem Statement

Managing an existing VPS requires knowledge of Linux, SSH, Nginx syntax, reverse proxies, SSL certificates, ports, DNS, systemd, application processes and log files.

Different engineers configure servers differently. A production server may contain:

```text
/etc/nginx/nginx.conf
/etc/nginx/sites-available/
/etc/nginx/sites-enabled/
/etc/nginx/conf.d/
/etc/nginx/snippets/
/etc/letsencrypt/
/var/www/
/opt/
/home/
```

It may also contain manually created files, legacy configuration, Docker-related configuration, custom include files, unused configuration, inconsistent naming, manually configured SSL, and several reverse-proxy patterns at once.

A user may know:

> "My application is running on port 3000 and I want `api.example.com` to point to it."

but not know how to change Nginx safely to achieve it.

Existing tools either manage reverse-proxy configuration **they created themselves**, or manage application deployment on servers **they provisioned**. Neither helps with a server that was hand-configured by someone else.

This product solves a narrower problem first:

> **Understand and safely control the Nginx configuration that already exists on the server.**

---

# 3. Product Vision

**Short term:** make existing Nginx configuration understandable and safely manageable through a visual interface.

**Long term:** become a control layer for existing VPS infrastructure (applications, Docker, PM2, systemd, SSL, networking, monitoring, security). See Section 19.

The MVP must **not** attempt the long-term vision.

---

# 4. Target Users

## 4.1 Primary persona — "Dev who deploys"

- Owns one or more VPSs and deploys web applications.
- Understands basic Linux and application concepts, and can provide SSH credentials.
- Does not want to hand-edit Nginx configuration and is afraid of breaking production.
- Wants a visual picture of the server.

> "My Node.js backend runs on port 3000. I want `api.example.com` to point to it."

## 4.2 Secondary persona — "Sysadmin"

- Wants to inspect servers quickly, visualize configuration across many domains, and reduce repetitive work.
- Needs raw configuration access and diffs.
- Will reject any tool that rewrites their files unexpectedly.

The secondary persona sets the bar for trust: **if the product ever silently damages a hand-written configuration, it has failed both personas.**

---

# 5. Core Product Principles

**P1 — Existing infrastructure first.** The product never assumes it configured the server. It works with what is already there.

**P2 — Read before write.** Connecting is read-only. The system never modifies a server merely because it was connected.

> Connect → Discover → Understand → Show → Ask → Modify

Not:

> Connect → Install things → Rewrite configuration

**P3 — Discover, don't assume.** Never assume `Ubuntu = /etc/nginx/sites-enabled/`. Discover the effective configuration, normalize it, then manage it.

**P4 — Never lose what you don't understand.** The system must never remove or alter configuration it does not model (Section 10.6).

**P5 — Every change is reversible.** Every change is previewed, backed up, validated, verified and recorded (Section 10.11).

**P6 — Honesty over magic.** When the system cannot understand or safely edit something, it says so and shows the raw configuration instead of guessing.

---

# 6. Key Decisions

These decisions are fixed for the MVP. Changing any of them requires updating this document.

| ID | Decision | Rationale |
|---|---|---|
| D1 | **Self-hosted, single-tenant.** VNM runs as a Docker Compose stack on the user's own machine or management server. It is not a hosted SaaS in the MVP. | Customers' SSH credentials never leave their infrastructure. Servers on internal networks, university networks and home labs are reachable. Removes the largest security and liability risk. |
| D2 | **One workspace, one or more named operators.** Local accounts; every operator has full rights in the MVP. No role-based access control yet. | Audit history needs a named user; RBAC is not needed to prove the core value. |
| D3 | **Agentless.** All operations run over SSH. An optional root-owned helper script (Section 11.3) is installed only by the user, deliberately. | Matches "existing infrastructure first"; nothing runs permanently on the server. |
| D4 | **TypeScript end-to-end.** Next.js frontend, Fastify backend, shared types. | One language across UI, API, parser and tests; well suited to AI-assisted development. |
| D5 | **Custom lossless Nginx parser.** Written in-house (TypeScript), preserving every byte, comment and position. | Existing parsers (e.g. crossplane) normalise formatting and cannot guarantee byte-identical round trips (G3). |
| D6 | **SQLite** as the database (via Drizzle ORM). | Self-hosted single-tenant; zero-ops; can move to Postgres later. |
| D7 | **Certbot `certonly --webroot`** for new certificates. Never `certbot --nginx`. | The certbot Nginx plugin rewrites configuration itself, which would conflict with VNM being the single writer. |
| D8 | **Editing existing configuration = directive-level patches.** Whole-file generation only for brand-new websites. | Guarantees P4. |

---

# 7. Scope

## 7.1 Discovery vs management

| Area | MVP Discovery (display) | MVP Management (change) |
|---|---|---|
| System (OS, CPU, RAM, disk, uptime) | Yes | No |
| Network (interfaces, IPs, listening ports) | Yes | No |
| Applications (Node.js, Python, PHP, Java, Docker, PM2, systemd) | Yes | No |
| Nginx service | Yes | Reload, restart (with confirmation) |
| Nginx websites / server blocks | Yes | Create, edit, delete |
| Reverse proxy routes | Yes | Create, edit, delete |
| Static sites | Yes | Create, edit root, delete |
| Redirects (incl. HTTP → HTTPS) | Yes | Create, edit, delete |
| SSL certificates | Yes (issuer, expiry, SANs, renewal) | Issue (Let's Encrypt), attach existing cert, enable HTTPS |
| Nginx logs | Yes (view, tail, filter) | No |
| Headers, caching, rate limiting | Yes (shown) | **No — post-MVP** |

## 7.2 Explicit non-goals for the MVP

- Application deployment (Git → build → deploy)
- Docker container management
- PM2 / systemd service management
- Database management
- Firewall management
- DNS management (creating or editing DNS records). *Reading* DNS to explain where a domain points is in scope (FR-804).
- Server optimisation or automatic remediation
- Wildcard certificates / DNS-01 challenges
- Managing Nginx inside Docker containers or panel-managed servers (detected and shown read-only)
- Hosted SaaS, multi-tenant accounts, role-based access control

---

# 8. Supported Environments

## 8.1 Target servers

| Item | Supported in MVP |
|---|---|
| OS | Ubuntu 20.04, 22.04, 24.04, 26.04; Debian 11, 12, 13 |
| Nginx | Mainline and stable ≥ 1.18, from distro packages or nginx.org packages |
| Init | systemd |
| Location | Any reachable host: AWS, Azure, GCP, DigitalOcean, Hetzner, Hostinger, university, office, home lab, local VM |
| Access | SSH (key or password) from the machine running VNM |

Detected but **read-only** in MVP: Nginx inside Docker, OpenResty, Plesk / cPanel / CloudPanel / aaPanel managed servers, RHEL-family distributions.

## 8.2 VNM host

- Any machine that can run Docker Compose (Linux, macOS, Windows with WSL2).
- Must have network reachability to the target servers' SSH ports.

## 8.3 Browsers

Latest two versions of Chrome, Firefox, Safari and Edge.

---

# 9. Competitive Landscape

| Tool | What it does | Why it doesn't solve our problem |
|---|---|---|
| Nginx Proxy Manager | Visual reverse-proxy management | Runs its own Nginx in Docker; does not manage an existing hand-written configuration |
| nginxconfig.io | Generates Nginx config in the browser | Generates new config only; no connection to a server; no safe apply |
| Webmin / Cockpit | General server administration | Nginx support is shallow and file-oriented; no normalized website model |
| CloudPanel / Plesk / cPanel | Full hosting panels | Expect to own the server and its configuration from the start |
| Coolify / Dokku / CapRover | Deployment platforms | Own the proxy layer; focus on deployment, not existing Nginx |

**Differentiator:** VNM is the only tool whose first job is to **understand and safely edit an existing, hand-written Nginx configuration without taking it over.**

---
# 10. Functional Requirements

Requirements use **MUST** (MVP-blocking), **SHOULD** (MVP, may slip one sprint) and **MAY** (nice to have).

## 10.1 Connection

**FR-101** The user MUST be able to add a server with: display name, host/IP, SSH port, username, and one authentication method.

**FR-102** Supported authentication:

| Method | MVP |
|---|---|
| SSH private key (with optional passphrase) | MUST — recommended in UI |
| SSH password | MUST — flagged as less secure |
| SSH agent, temporary token, installed agent, VPN/Tailscale, reverse connection | Out of scope |

**FR-103** On first connection the system MUST display the server's host key fingerprint and require explicit confirmation (trust on first use). The fingerprint MUST be stored. If it changes later, the connection MUST be blocked and the user alerted; the system MUST NOT silently re-trust.

**FR-104** "Test connection" MUST report, separately: TCP reachability, SSH authentication, host key status, and the **access mode** available (Section 11.2): read-only, helper, interactive sudo, or root.

**FR-105** The user MUST be able to edit connection details and delete a server. Deletion MUST remove credentials, fingerprint and cached discovery data.

**FR-106** Connection flow:

```text
Add Server ─► Test connection ─► Confirm host key ─► Detect access mode
                                                          │
                                                          ▼
                              Read-only discovery ─► Build server model ─► Dashboard
```

## 10.2 System & Network Discovery

**FR-201** The system MUST collect, read-only:

| Data | Source (first choice → fallback) | Needs root |
|---|---|---|
| Hostname | `hostname` | No |
| OS name/version | `/etc/os-release` | No |
| Kernel, architecture | `uname -r -m` | No |
| CPU count | `nproc` | No |
| Memory | `/proc/meminfo` | No |
| Disk usage, filesystems, mounts | `df -PT` | No |
| Uptime | `/proc/uptime` | No |
| Interfaces and IPs | `ip -j addr` → `ip addr` | No |
| Listening TCP/UDP ports | `ss -tulnH` | No |
| Process owning each port | `ss -tulnpH` | **Yes** |
| Firewall status | `ufw status` / `nft list ruleset` (only if readable) | Usually |

**FR-202** Every discovery command MUST have a timeout (NFR-203). A failed or unavailable command MUST produce a "not available" value with a reason, never an error that stops discovery.

**FR-203** Each discovery run MUST be stored as an immutable **snapshot** with a timestamp, the raw outputs, and parsed results. The user MUST be able to re-run discovery on demand.

## 10.3 Application Discovery (display only)

**FR-301** The system SHOULD detect, and link to listening ports where possible:

| Technology | Detection |
|---|---|
| Node.js, Python, PHP-FPM, Java | `ps -eo pid,user,comm,args` + port ownership |
| PM2 | `pm2 jlist` as the owning user (if available) |
| Docker / Compose | `docker ps --format '{{json .}}'` (if permitted) |
| systemd services | `systemctl list-units --type=service --state=running --no-pager` |

**FR-302** Application discovery is informational. It MUST NOT offer any management action in the MVP.

## 10.4 Nginx Discovery

**FR-401** The system MUST determine: whether Nginx is installed; whether it is running; version; binary path; compiled modules and configure arguments (`nginx -V`); main configuration path (`--conf-path`); the list of loaded configuration files.

**FR-402** The **list of loaded files and the include graph** MUST come from `nginx -T`, split into files by its `# configuration file <path>:` markers. File **contents** used for parsing, hashing (FR-1102) and patching MUST be read directly from disk (helper `read-config`). `nginx -T` output is never used as the bytes of a file: it prints a file only once even when it is included several times, and its markers and trailing newlines make it unreliable as an exact copy.

**FR-403** If `nginx -T` is unavailable (e.g. read-only mode where private keys are unreadable), the system MUST fall back to **file-walk mode**: start at the main configuration path, follow `include` directives (including globs) and read each file directly. Results from file-walk mode MUST be labelled "lower confidence".

**FR-404** The system MUST detect and flag environments that are read-only in the MVP:

| Environment | Signals |
|---|---|
| Nginx in Docker | Port 80/443 owned by `docker-proxy`; no host `nginx` master; container image name |
| Hosting panel | Presence of `/usr/local/psa`, `/usr/local/cpanel`, `/home/clp`, `/www/server/panel`, or panel markers in config |
| OpenResty | `nginx -V` output / `openresty` binary |
| Unsupported distro | `/etc/os-release` not in Section 8.1 |

**FR-405** The system MUST discover **disabled websites**: files in `sites-available/` that are not linked from `sites-enabled/`. These are shown as "Disabled", never hidden.

**FR-406** The system MUST extract, per `server` block: file and line range, `listen` directives (port, IPv4/IPv6, `ssl`, `http2`, `default_server`, `proxy_protocol`), `server_name` values, SSL certificate/key paths, `location` blocks with their match type, `proxy_pass` targets (including `upstream` resolution), `root`/`alias`, `return`/`rewrite` redirects, and `access_log`/`error_log` paths.

**FR-407** The system MUST report configuration issues without fixing them: duplicate `server_name` on the same port across files, missing default server, `proxy_pass` targets not listening, certificate files missing or expired, and `nginx -t` warnings.

**FR-408** For each SSL certificate referenced, the system MUST read (metadata only, never the private key): subject, SANs, issuer, validity dates, and whether the certificate covers the block's `server_name` values.

**FR-409** The system SHOULD detect certificate renewal mechanisms: certbot systemd timer, certbot cron entry, acme.sh cron entry.

**FR-410 Config not yet reloaded.** `nginx -T` reads the disk, not the running configuration. So the system MUST detect when the configuration on disk may differ from what Nginx is running: any loaded file with an mtime later than the master process's last (re)load. This is best effort: the master start time plus any `reload` entries in the error log since then. When detected, the dashboard MUST show "Configuration on disk differs from the running configuration". Before any change, the operator MUST acknowledge that the reload will also apply those unrelated edits, and the preview MUST list the affected files.

## 10.5 Effective Configuration & Normalized Model

**FR-501** Discovered configuration MUST be converted into a normalized model. Example:

```nginx
server {
    listen 443 ssl;
    server_name api.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
    }
}
```

becomes:

```json
{
  "id": "srv_7f3a",
  "source": { "file": "/etc/nginx/sites-enabled/api.conf", "lines": [1, 8] },
  "domains": ["api.example.com"],
  "listen": [{ "port": 443, "ssl": true, "ipv6": false, "defaultServer": false }],
  "ssl": { "enabled": true, "certificate": null },
  "managementLevel": "managed",
  "routes": [
    {
      "path": "/",
      "match": "prefix",
      "type": "reverse_proxy",
      "target": { "scheme": "http", "host": "127.0.0.1", "port": 3000 },
      "source": { "file": "/etc/nginx/sites-enabled/api.conf", "lines": [5, 7] }
    }
  ],
  "unsupported": []
}
```

**FR-502** Every element of the normalized model MUST carry a reference back to its source file and position in the syntax tree.

**FR-503** The normalized model is a **view**. It MUST NOT be the source of truth for writing existing configuration (Section 10.6).

## 10.6 Edit Strategy & Round-Trip Guarantees

This is the hardest technical problem in the MVP and the one most likely to cost user trust.

### 10.6.1 Parsing

- Parse each configuration file into a **concrete syntax tree (CST)** that keeps, for every token, directive and block: file path, line/byte offsets, original text, whitespace and attached comments.
- The normalized model (10.5) is built on top of the CST.

### 10.6.2 Management levels

Every `server` block is classified at discovery time:

| Level | Meaning | UI behaviour |
|---|---|---|
| **Managed** | Every directive in the block is understood by the model | Fully editable in Visual Mode |
| **Partially managed** | Contains constructs the model does not represent: `if`, `map` references, regex locations, `lua_*`, variables in `proxy_pass`, unknown directives, custom snippets | Supported fields editable; unsupported directives shown read-only and always preserved |
| **Read-only** | In an environment from FR-404, in a file that failed to parse, or discovered in file-walk mode | Visible, not editable in Visual Mode |

Blocks carrying `# managed by Certbot` markers are **partially managed**. Marked lines are preserved exactly.

**Includes inside blocks.** A `server` or `location` block may pull in directives from another file (e.g. `include snippets/ssl-params.conf;`). Those directives:
- are shown in the model with their **own** source file and line (FR-502 references cross file boundaries)
- are **read-only in Visual Mode** by default, because editing a snippet changes every block that includes it
- make the including block **Partially managed (shared snippet)**, and the UI lists every other block that uses the same snippet

A patch MUST NOT copy a directive out of a snippet into the block, or remove the `include`.

**Inherited directives.** Directives inherited from an enclosing context (`http {}`, or `server {}` for a `location`) are shown as effective values labelled "inherited from `<file>:<line>`". Examples: `ssl_certificate`, `proxy_*`, `access_log`. Patches set a value in the block being edited only when the user explicitly overrides it. They never move or duplicate the inherited directive.

### 10.6.3 How edits are applied

Edits to existing configuration are **directive-level patches** on the CST, never regeneration of a block or file. Supported patch operations:

| Operation | Example |
|---|---|
| `setArgs(directive, args)` | change `proxy_pass` target |
| `insertDirective(block, directive, position)` | add `return 301 https://$host$request_uri;` |
| `removeDirective(directive)` | only if created by VNM or fully understood |
| `insertBlock(parent, block, position)` | add a `location` block |
| `removeBlock(block)` | only if the block is fully managed |

New indentation MUST match the surrounding block's indentation style (spaces/tabs, width).

New websites are the only case where configuration is **generated** from the model. They are written as new files (10.6.5).

### 10.6.4 Guarantees

| ID | Guarantee | How it is enforced |
|---|---|---|
| **G1 — Locality** | Bytes outside the patched spans are unchanged | Unit tests diff before/after; only patched lines may differ |
| **G2 — No silent loss** | Never remove or alter a directive, block or comment that the model does not represent | Patch engine refuses operations on unsupported nodes |
| **G3 — Round-trip identity** | Parse → serialize with no edits is byte-identical | Release-blocking test across the whole fixture corpus |
| **G4 — Verified intent** | After apply, re-parse; the semantic diff between old and new models equals the requested change and nothing else | Checked in the change pipeline before reload |

### 10.6.5 Where new configuration is written

Follow the discovered layout, never impose one:

1. If `sites-enabled/` is included and its entries are symlinks into `sites-available/` → write `sites-available/<domain>.conf`, then symlink it into `sites-enabled/`. (`sites-available/` is not itself included. The helper treats it as writable because it is the symlink target of an included directory, as in 11.3.)
2. Else if `conf.d/*.conf` is included → write `conf.d/<domain>.conf`.
3. Else → ask the user to choose from the discovered include directories.

Before creating a website, the system MUST check for an existing `server_name` on the same port in **all** loaded files and block the change if one exists.

### 10.6.6 Acceptance

- A fixture corpus of at least 30 real-world configurations is maintained (Section 14.2).
- G3 passes on 100% of the corpus.
- At least 80% of `server` blocks in the corpus classify as Managed or Partially managed. The team curates the corpus, so the same figure is also measured on R2 beta servers (Section 15).

## 10.7 Visualization & Dashboard

**FR-701** The dashboard MUST show:

```text
Server: my-production-server        🟢 Connected   Access mode: Helper
Ubuntu 24.04 · 8 CPU · 32 GB RAM · 1 TB disk (67% used) · Up 41 days

Nginx  🟢 Running · 1.26.2 · 14 config files

Websites   6 total · 5 HTTPS · 4 reverse proxy · 1 static · 1 disabled
Apps       Node.js 3 · Python 1 · Docker 4 containers · PM2 3 processes

Alerts
⚠ Certificate for shop.example.com expires in 12 days
⚠ api.example.com → 127.0.0.1:4000 — nothing listening on :4000
```

**FR-702** The system MUST render a topology view: **Internet → Nginx → Domain → Route → Target** (port/application, directory, or redirect destination). Targets MUST be linked to discovered applications where the port owner is known.

```text
Internet
   │
   ▼
 Nginx
   ├── example.com ─────────► :3000  (node · PM2 "web")
   ├── api.example.com ─────► :4000  (⚠ not listening)
   └── static.example.com ──► /var/www/site
```

**FR-703** Alerts are computed at discovery time and on page view. Background scheduled polling is out of scope for the MVP.

## 10.8 Website Management

**FR-801** The primary object in the UI is a **Website**: one or more `server` blocks whose `server_name` sets **overlap**, e.g. the port-80 redirect block and the port-443 block. Grouping rules:
- Blocks are grouped transitively by any shared exact name. Example: `example.com www.example.com` on 443 and `example.com` on 80 form one Website.
- The Website is named after its first non-`www` exact name.
- Wildcard and regex names (`*.example.com`, `~^…`) never cause grouping. Each such block is its own Website.
- A block is in exactly one Website. The detail page lists the names of each member block, so partial overlaps stay visible.

```text
api.example.com                 Status 🟢   Management: Managed
HTTPS: Enabled   HTTP → HTTPS: Enabled
Type: Reverse proxy   Target: 127.0.0.1:3000
Source: /etc/nginx/sites-available/api.conf (lines 1–24)
```

**FR-802** Add Website form:

```text
Domain            [ api.example.com ]
Type              ○ Reverse proxy   ○ Static website   ○ Redirect
Reverse proxy →   Host [127.0.0.1]  Port [3000]  Path [/]
Static →          Root directory [/var/www/site]
Redirect →        Destination URL [https://example.com]  Code [301 ▾]
HTTPS             ☑ Enable   (certificate: ○ Issue with Let's Encrypt  ○ Use existing)
HTTP → HTTPS      ☑ Redirect
```

**FR-803** Supported management actions (Managed and Partially managed websites):

| Action | MVP |
|---|---|
| Create reverse proxy / static / redirect website | MUST |
| Change proxy target host/port | MUST |
| Add / edit / remove a `location` route | MUST |
| Enable HTTPS with an existing or new certificate | MUST |
| Enable/disable HTTP → HTTPS redirect | MUST |
| Delete website (with confirmation) | MUST |
| Remove a `location` route | MUST (Lean MVP) |
| Enable / disable website (sites-enabled layouts) | SHOULD |
| Headers, caching | Post-MVP |

**FR-805 Whole-file website actions.** Enable, disable and delete never edit lines inside a file, so they are allowed on Managed **and Partially managed** websites:
- **Disable** removes the website's `sites-enabled/` symlink; the file in `sites-available/` is kept. Only websites loaded through such a link can be disabled.
- **Enable** creates the link again. It is refused if one of the website's domains is already live on the same port.
- **Delete** removes the file and its link, after a backup. The operator types the domain to confirm. A deleted disabled file (e.g. a `.bak` copy) needs the same confirmation.
- All three are refused when the file also contains another website, or when the website spans several files.
- The intent check (G4) requires that exactly this website's server blocks change state, and nothing else. Health checks do not count the affected domains as "stopped responding".
- History can undo each one through the full pipeline.

**Remove route.** Removes one top-level `location` block (its bytes, plus its line when the block stands alone on it). Refused for nested locations, locations from shared snippets, locations containing nested locations, and a website's only route.

**FR-804 Domain DNS check.** When the user types a domain for a new website, the system MUST check its DNS and show the result live in the form and again as a warning in the preview (FR-1104). The check warns but never blocks, because Nginx is often configured before DNS propagates.

It reports two things:

| Check | How | Result shown |
|---|---|---|
| **Points to this server** | A and AAAA lookup, compared with the server's addresses: the SSH host (resolved if it is a name) plus the server's own IPs (`hostname -I`, from discovery; loopback excluded) | ✓ `domain → IP (this server)` · ⚠ points to other IPs (with the record to change) · ⚠ mixed: some records point here, some elsewhere · ⚠ no record yet (with the A record to add) · lookup error |
| **Nameservers** | NS lookup, walking up to the parent zone when the name has none of its own (e.g. `email.example.com` → `example.com`); each nameserver resolved to its IPs | Zone, nameserver names and, where recognised, the provider (GoDaddy, Cloudflare, AWS Route 53, …), with a note that records are changed there |
| **Self-hosted DNS** | If a nameserver resolves to this server, send a DNS query for the domain to the server's IP on port 53 | ✓ nameservers are on this VPS and it answers · ⚠ nameservers point here but nothing answers on port 53 |

Rules:
- Lookups go to DNS servers directly, never through the VNM host's `/etc/hosts`, so a local override cannot produce a false ✓.
- The result names where to fix a problem ("change its A record at GoDaddy to 203.0.113.10"), but VNM MUST NOT create or edit DNS records (7.2).
- Lookups run from the VNM host, so split-horizon DNS or a server on a private network can give a different answer than the public internet sees; the check says "points to" and nothing stronger.

## 10.9 SSL Management

**FR-901** Display per website: status, issuer, SANs, expiry, days remaining, renewal mechanism.

**FR-902** Before issuing a certificate, the system MUST run pre-flight checks and show the results:

| Check | Method |
|---|---|
| Domain resolves to this server | FR-804 (A/AAAA vs. the server's addresses, plus nameservers) |
| Port 80 reachable for the domain | Temporary probe file written to the ACME webroot (helper `acme-probe`), fetched over `http://<domain>/.well-known/acme-challenge/<token>` from the VNM host. **Best effort:** the VNM host may share a network with the server, so a pass doesn't prove Let's Encrypt can reach it. The UI says so. |
| ACME challenge location present | The website serves `/.well-known/acme-challenge/` from the ACME webroot (see FR-903) |
| Certbot installed | `certbot --version`; if missing, show install instructions (do not auto-install) |

**FR-903** Issuance MUST use:

```text
certbot certonly --webroot -w /var/www/vnm-acme -d <domain> \
  --deploy-hook "systemctl reload nginx"
```

- **ACME webroot:** VNM uses one dedicated webroot, `/var/www/vnm-acme`, for every website, including reverse proxies that have no webroot of their own.
- **Challenge location:** before issuance, VNM inserts this into the website's port-80 block through the change pipeline:
  `location ^~ /.well-known/acme-challenge/ { root /var/www/vnm-acme; }`
  The location is **kept** after issuance so that `certbot renew` keeps working. If the port-80 block is a pure `return 301` redirect, the location is inserted before the `return`, and the redirect moves into `location / { … }`.
- **Deploy hook:** required. Without it, certificates are renewed but never served, because certbot doesn't reload Nginx.
- After issuance, VNM patches `ssl_certificate` / `ssl_certificate_key` into the website through the change pipeline (10.11). The helper validates `<domain>` against `server_name` values and hard-codes the webroot and deploy hook; neither can be supplied by the caller.

**FR-904** Development and automated tests MUST use the Let's Encrypt **staging** environment.

**FR-907 Own certificate.** The operator may paste (or load from files) a PEM certificate chain and private key instead of using Let's Encrypt.
- Checked on the VNM host before anything is sent: both parse, the key belongs to the certificate, the certificate is currently valid, a passphrase-protected key is refused. Warnings (not blocks) for names not covered, self-signed certificates, expiry within 14 days, a missing or misordered intermediate.
- Written to `<root>/<name>/<timestamp>-<random>/fullchain.pem` (0644) and `privkey.pem` (0600) in a new 0700 directory, through the change pipeline, so no existing file is ever overwritten. `<root>` follows the server's convention: the folder its hand-installed certificates already use (`/etc/nginx/ssl`, `/etc/nginx/certs`, `/etc/nginx/certificates`, `/etc/nginx/tls`, `/etc/ssl/nginx`), else `/etc/ssl/vnm`; `VNM_SSL_DIR` forces one. `nginx -t` then proves Nginx can load them. If the uploaded certificate (same SHA-256 fingerprint) is already on the server with a key the configuration pairs with it, that file is used and nothing is copied.
- The private key is never returned by the API, never shown in diffs, never logged, and is kept in the change record only encrypted with the master key (11.5), and only until it is written: it is removed when the change finishes (whatever the outcome), when the preview is cancelled, and when an unapplied preview expires after one hour (the change is then cancelled). A `.pfx` password is never stored.
- Renewal is the operator's job; expiry alerts (US-704) apply.
- **Formats:** PEM (pasted or loaded from files), or a **.pfx/.p12** bundle plus its password. The bundle is converted to PEM on the VNM host, in memory; the password is used once and never stored or logged. The served chain is the leaf followed by its intermediates (a root CA in the bundle is left out).
- **A certificate already on the server:** any valid certificate from the latest discovery (e.g. a wildcard used by another site). Its private-key path is taken **only from the configuration** (a block that already pairs them) or from certbot's layout (`live/<name>/privkey.pem`), never from user input. Nothing is uploaded. Warnings for names not covered and for certificates expiring within 30 days.
- **Validation messages (FR-907c):** failures are explained in plain language (e.g. "The uploaded certificate does not match the uploaded private key."). Parser messages, key types, subject, issuer and fingerprint are available under "Show technical details" (never key material). The CA/intermediate chain may be given as a separate optional file.
- **Coverage (FR-907d):** coverage is decided from the certificate's SAN (or CN) names, never its file name. A wildcard covers exactly one label (`*.example.com` covers `api.example.com`, not `example.com` or `a.b.example.com`). Reusing a certificate that does not cover every name of the site is refused; an uploaded one that doesn't is allowed with a warning.
- **Review and activation check (FR-907e):** the preview shows the current and the new certificate (source, issuer, expiry, names, path), the number of server blocks changed, and other sites that keep the current certificate. After the reload, VNM connects to each name over TLS with SNI (`openssl s_client` on the server) and compares the served certificate's SHA-256 fingerprint with the new one. A different or missing certificate rolls the change back: "New certificate was NOT activated … The previous certificate and configuration have been restored." Without openssl on the server the check is skipped with a warning. (Let's Encrypt issuance is not fingerprint-checked, because the certificate does not exist when the change is planned.)
- **Let's Encrypt pre-checks (FR-903a):** before certbot is called, VNM refuses with what to fix when: a name is a wildcard; certbot is missing; nothing listens on port 80; two server blocks answer a name on port 80 (Nginx would pick one, which may not serve the challenge); DNS does not point to the server. It also fetches `http://<name>/` from the VNM host and warns when port 80 cannot be reached (the server can't see its own firewall). certbot failures are translated: DNS not found, port 80 unreachable (firewall), challenge file not served (another server, CDN or block answers), rate limit, CAA record; the raw certbot lines follow in brackets.
- **Challenge location on HTTPS sites (FR-903b):** for replacement and renewal the challenge location goes into every port-80 block of the site. A block that redirects with a server-level `return` gets it moved into `location / { … }` (a server-level return would also answer the challenge); a Certbot-style block (`if ($host = …) { return 301 https://$host$request_uri; }` plus `return 404`) is left untouched: Let's Encrypt follows that redirect to HTTPS, so the challenge location goes into the site's HTTPS blocks for those names instead. Other `if` rules, or a server-level return plus other locations, are refused. After a VNM renewal certbot's stored renewal method becomes webroot, which keeps working because the challenge location stays. The intent check requires every port-80 block to serve challenges and every existing route and redirect to stay.
- **Renew now (FR-903c):** for a Let's Encrypt certificate: challenge location where missing → `certbot certonly --webroot --force-renewal --cert-name <same name>` for all its names → reload → served-certificate check against the newly issued certificate. The configuration keeps pointing at the same `live/` path. Refused for uploaded, server and externally managed certificates, and when a name on the certificate is not served by a site here. Renewing more than 30 days early warns about Let's Encrypt's weekly limit. The Certificates page shows when certbot's timer next runs, and when no timer or cron was found it explains how to turn it on (VNM does not install or enable software).
- **Source (FR-907a):** each certificate is classed as Let's Encrypt (certbot; automatic renewal shown only when a timer or cron was found), uploaded with VNM (`/etc/ssl/vnm`), installed on the server (unknown origin, no renewal), or **externally managed** (acme.sh, CloudPanel, Plesk, aaPanel, cPanel, DirectAdmin, Hestia/Vesta, Caddy or Virtualmin path conventions, or a server whose whole Nginx is panel/Docker-managed). VNM never renews uploaded or external certificates. Externally managed ones can be inspected; replacing one on a site requires the user to confirm that the site stops using it (enforced server-side).
- **HTTPS analysis and Manage certificate (FR-907b):** before any choice, VNM shows what it found for the website: HTTP/HTTPS blocks, redirect, current certificate(s) with source, expiry and renewal, Certbot markers, inherited or shared-file certificate settings, other sites sharing the certificate, and how many blocks would change. Only the options that would actually work are offered (the planners are dry-run); the others show why not. "Keep the current certificate" is the default when the site already has HTTPS.
- **Replace certificate:** on a website that already has HTTPS, only the arguments of `ssl_certificate` / `ssl_certificate_key` change in each of its TLS server blocks; comments (e.g. `# managed by Certbot`) and everything else are kept. A certificate inherited from `http {}` gets a server-level override, so other sites keep theirs. A certificate set in a shared snippet is refused. The intent check allows only certificate directives of that website to change. New files go into a fresh directory, so the files in use are never overwritten; the old files stay on disk. Replacing a Let's Encrypt certificate warns that certbot keeps renewing the old one. An HTTPS site with an uploaded or server certificate can be switched to Let's Encrypt; one that already uses Let's Encrypt is renewed instead.

**Scope for enabling HTTPS:** an enabled website (not the catch-all default site) whose serving server blocks all lack TLS; every one of them is changed. Blocks may listen on any TCP port (not unix sockets or `proxy_protocol`). A site that is already partly HTTPS is refused (use Replace certificate), and so are two blocks that would answer the same name on 443. When the redirect is chosen, each block moves to 443 (`addr:port` → `addr:443 ssl`) and a new block on its old ports redirects, keeping the ACME location on port 80. Otherwise `listen 443 ssl` is added and HTTP stays available. Let's Encrypt needs at least one block on port 80. If certbot fails, the first step (the challenge location) stays applied and the change is reported as **partially applied**; Restore undoes it.

**FR-905** Out of scope: wildcard certificates, DNS-01, non-certbot ACME clients for issuance (existing certificates from any issuer are still displayed and attachable).

**FR-906 Compound changes.** Some user actions need several pipeline passes. The main example is "create website with HTTPS" (Appendix A): create the HTTP site with its challenge location, issue the certificate, then patch HTTPS in.
- A compound change has **one change ID** and one audit record. Each pass runs the full pipeline (10.11) as a numbered step, with its own backup.
- Steps run in order and stop at the first failure. Steps that already finished are **not** rolled back automatically, because each one left a verified-good state.
- The result states clearly what was and wasn't applied, e.g. "`api.myapp.com` is live over HTTP; certificate issuance failed: <reason>". It offers **[Retry HTTPS]** and **[Undo whole change]**. Undo is a new change that restores the step-1 backup through the pipeline.
- The preview for a compound change lists every step before anything runs.

## 10.10 Configuration Editor Modes

**FR-1001 Visual Mode:** forms for domain, type, target, routes, HTTPS, redirects.

**FR-1002 Advanced Mode:** raw configuration of a file, with syntax highlighting. Edits in Advanced Mode MUST go through the same change pipeline (10.11): preview, backup, validate, reload, health check. After an Advanced Mode edit, the file is re-parsed and its management level recalculated.

## 10.11 Configuration Change Safety

Every change follows one pipeline. There are no shortcuts, including from Advanced Mode.

```text
 Drift check #1 ── changed since discovery? ── Yes ──► Re-discover, rebuild preview
        │ No
        ▼
 Build patch + Preview (FR-1104)          (no lock held while the user reads)
        │
   User confirms
        │
        ▼
 Acquire server lock (FR-1101)
        │
        ▼
 Drift check #2 (FR-1102) ── changed? ── Yes ──► Release lock, re-discover, new preview
        │ No
        ▼
 Health baseline (FR-1109)
        │
        ▼
 Backup affected files (FR-1105)
        │
        ▼
 Write candidate files atomically (FR-1103)
        │
        ▼
 Verify intent (G4) ── mismatch ──► Restore backup ──► Report error
        │ match                     (no nginx -t, no reload)
        ▼
     nginx -t
   ┌────┴────┐
 Fail      Pass
   │          │
   ▼          ▼
 Restore    Reload (FR-1107)
 backup       │
   │     ┌────┴────┐
   ▼   Fail      Pass
 Report   │         │
 error    ▼         ▼
       Restore   Health checks (FR-1108)
       + reload       │
                 ┌────┴──────────┐
           Rollback trigger   All pass / warnings only
                 │                 │
                 ▼                 ▼
          Restore + reload      Done
                 │                 │
                 └──────┬──────────┘
                        ▼
              Audit record + release lock
```

Every "Report error" and "Restore" path also ends in the audit record and releases the lock.

The pipeline runs in the API process and does not depend on the browser. If the browser tab closes or the network drops mid-change, the pipeline runs to completion. When the operator reopens the server, the UI reattaches to its progress stream over SSE, or shows the final result.

**FR-1101 Locking.** Only one change may be in progress per server. The lock is taken when the user confirms the preview and held until the audit record is written. Other operators see "Change in progress by <user>". A lock held by a pipeline that has stopped reporting progress expires after 10 minutes. A running pipeline renews its lock at every step.

**FR-1102 Drift detection.** At discovery the system records a SHA-256 hash of every loaded configuration file, computed from the on-disk bytes (FR-402). Drift is checked **twice**: when the preview is built, and again right after the lock is taken, because the user may leave the preview open for minutes. Each check re-hashes every file the change will touch and re-reads the include list. If anything changed (e.g. an edit over SSH), the change is not applied; the user sees what changed and a fresh preview.

**FR-1103 Atomic writes.** Candidate files are written to a temporary file in the same directory, then moved into place with `rename`, preserving the original owner, group and mode.

**FR-1104 Preview.** Before applying, show:
- a plain-language summary, e.g. "api.example.com: proxy target 127.0.0.1:3000 → 127.0.0.1:4000"
- the files that will be modified or created
- a unified diff (collapsed in Visual Mode, expanded in Advanced Mode)
- warnings, e.g. "Nothing is currently listening on 127.0.0.1:4000"

```text
Review Changes — api.example.com

BEFORE   127.0.0.1:3000
AFTER    127.0.0.1:4000
Files    /etc/nginx/sites-available/api.conf (1 line changed)
Other configuration: no changes
⚠ Nothing is currently listening on 127.0.0.1:4000

[Cancel]   [Show diff]   [Apply changes]
```

**FR-1105 Backup.** Before any write:
- copy every file that will be modified to `/var/lib/vnm/backups/<change-id>/`, preserving paths, owner, group and mode
- record the file list, hashes and change ID in the VNM database
- restoring = copy files back and remove any files and symlinks the change created
- retain at least the last 20 backups per server

**FR-1106 Validation.** `nginx -t` validates the entire live configuration, so it runs after candidate files are in place. On failure: restore the backup, run `nginx -t` again to confirm the restored state is valid, and show the error mapped to file and line where possible. **Nginx MUST NOT be reloaded when `nginx -t` fails.**

```text
❌ Configuration was not applied.
nginx -t failed: duplicate listen options for [::]:443
  in /etc/nginx/sites-available/api.conf:3
Your previous configuration has been restored and verified.
```

**FR-1107 Reload.** Use `systemctl reload nginx` (or `nginx -s reload` when systemd is not managing Nginx). A successful exit code is not sufficient. The reload is successful only if all of these hold:
- the master PID is unchanged
- new worker PIDs exist
- the error log has no `[emerg]` entries since the reload timestamp

The timestamp comes from the **server's** clock (`date +%s` run on the server just before the reload), never the VNM host's. If a reload fails after `nginx -t` passed (e.g. unreadable certificate, port already bound), Nginx keeps serving with old workers; the system MUST detect this, restore the backup and reload again.

**FR-1108 Health checks.** Each check has a defined vantage point and consequence:

| Check | Runs from | On failure |
|---|---|---|
| Nginx active (`systemctl is-active`, master PID) | Server | Auto-rollback |
| No `[emerg]` in error log since reload | Server | Auto-rollback |
| Expected listen ports bound (`ss -tln`) | Server | Auto-rollback |
| Changed domain responds locally (`curl --resolve <domain>:<port>:<listen address>`) | Server | Auto-rollback on connection or TLS failure; 502/504 = warning |
| **Previously healthy domains still respond locally** (compared with the FR-1109 baseline) | Server | Auto-rollback |
| Served certificate covers the domain | Server | Warning |
| Proxy backend reachable | Server | Warning (the backend is not Nginx's fault) |
| Public reachability via DNS | VNM host | Warning; skipped for private-network servers |

Rules for local HTTP checks, to avoid false rollbacks:
- **"Responds" means any HTTP response**, including 3xx, 401, 403 and 404. Only connection failures, TLS handshake failures and timeouts count as "not responding".
- **Connect to the real listen address** from the `listen` directive, not always `127.0.0.1`. `listen 203.0.113.5:443` is checked at `203.0.113.5`. Wildcard and `[::]` listens use `127.0.0.1` / `[::1]`.
- **`proxy_protocol` listeners** are checked with `curl --haproxy-protocol`. If that isn't supported, they're skipped.
- A domain is only compared with its baseline result. A domain that didn't respond in the baseline can't trigger a rollback.
- **Skipped checks are listed in the report with the reason**, e.g. "skipped: proxy_protocol not supported by curl 7.58". They are never silently counted as passing.
- Checks run in parallel within NFR-201's channel limit. Each check has a 5 s timeout. The "previously healthy domains" check is capped at 50 domains per change: every changed domain plus a deterministic sample of the rest. The report states how many were sampled.

Auto-rollback restores the backup, reloads, re-runs the checks against the restored state, and reports both results. For warnings, the change stays applied and a one-click restore is offered.

**FR-1109 Health baseline.** Right before backup, the system runs the local HTTP checks from FR-1108 against the current state and records the results with the change. They define which domains were "previously healthy".

```text
Nginx reload ✓   Port 443 ✓   api.example.com ✓   Other 5 websites ✓
Backend 127.0.0.1:4000 ⚠ not reachable
Change applied with 1 warning.   [Restore previous configuration]
```

## 10.12 Logs

**FR-1201** View access and error logs discovered from configuration (`access_log`, `error_log`), per website where configured separately.

**FR-1202** Show the last 1,000 lines by default and support live tail. Never download a whole log file larger than 10 MB.

**FR-1203** Filter by domain, status code, time range and error level. Parsing MUST use the `log_format` discovered for that log; if the format is custom and unparseable, show raw lines with text search only.

## 10.13 Nginx Operations

**FR-1301** Show service status. Offer **Reload**, **Restart**, **Stop** and **Start**. Explain the difference in the UI: reload applies configuration without dropping connections; restart briefly interrupts all websites; stop takes every website offline until started again.

**FR-1302** Restart and Stop MUST require typing the server name to confirm (checked by the API, not only the UI). Every service action is previewed, recorded in the audit history and verified:
- Reload, Restart and Start run `nginx -t` first and do nothing if it fails.
- Reload is verified as in FR-1107. Restart and Start are verified by a running master process (a new one for Restart). Stop is verified by the master process being gone.
- After Reload, Restart or Start, websites are checked (FR-1108) and reported. Nothing is rolled back, because no configuration changed.
- Service actions are not "restorable"; the controls themselves are the undo.

## 10.14 Audit History

**FR-1401** Every change attempt (successful, failed, rolled back) MUST be recorded: change ID, operator, server, timestamp, summary, files, diff, pipeline step results, final status.

```text
06:32  Changed api.example.com   Port 3000 → 4000   Vishnu   ✓ Applied        [View diff] [Restore]
06:10  Created shop.example.com                     Vishnu   ↺ Rolled back    [View details]
Yesterday  Enabled HTTPS for example.com            Vishnu   ✓ Applied        [View diff] [Restore]
```

**FR-1402** "Restore" creates a **new change** that goes through the full pipeline (10.11). It never bypasses validation.

---

# 11. Access, Privileges & Security

## 11.1 Honest privilege statement

Anyone who can write Nginx configuration and reload Nginx effectively has root on that server: the Nginx master runs as root, and configuration can load modules and read any file. The privilege model below therefore limits accidents and blast radius and makes every action auditable. It does **not** claim to protect the server from the product itself. This is stated in the onboarding UI.

## 11.2 Access modes

| Mode | Setup | Capabilities |
|---|---|---|
| **Read-only** | Unprivileged SSH user, no sudo | Partial discovery: system info, ports without process names, world-readable config (file-walk mode). No management. |
| **Helper (recommended)** | Unprivileged SSH user + root-owned helper script + one sudoers line | Full discovery and management |
| **Interactive sudo** | SSH user with sudo password, entered per session | Full discovery and management. Password held in memory for the session only, never persisted. |
| **Root login** | `root` over SSH | Full; supported but flagged in the UI as discouraged |

Tip shown in onboarding: on Debian/Ubuntu, adding the SSH user to the `adm` group allows log reading in Read-only mode.

## 11.3 Helper script

A single root-owned script, `/usr/local/sbin/vnm-helper`, exposes a fixed set of subcommands. The user installs it deliberately during onboarding using a copy-paste snippet whose full source they can read. VNM never installs it automatically.

**Config directories** (used in the restrictions below) are:
- every directory that contains a file loaded by the current `nginx -T`
- every directory named in an `include` glob
- `sites-available/`, when `sites-enabled/` is included and contains symlinks into it

**Read set** (shipped from R1; all an R2 read-only beta user needs):

| Subcommand | Purpose | Restriction (validated inside the script) |
|---|---|---|
| `dump-config` | `nginx -T` | none |
| `version` | `nginx -V` | none |
| `listeners` | `ss -tulnpH` | none |
| `read-config <path>` | exact bytes of a config file (FR-402, FR-405) | path must be a regular file in a config directory |
| `stat <path…>` | owner, group, mode, mtime, type | path must be in a config directory, or be a `root`/`alias` in current `nginx -T` |
| `list-dir <dir>` | entries of a directory, with symlink targets | dir must be a config directory |
| `hash <path…>` | SHA-256 of files (FR-1102) | as for `read-config` |
| `read-log <path> [lines]` | tail a log | path must be an `access_log`/`error_log` in current `nginx -T` |
| `tail-log <path>` | stream a log | same as above |
| `read-cert <path>` | certificate metadata (never the private key) | path must be an `ssl_certificate` in current `nginx -T` |
| `test` | `nginx -t` | none |
| `self-version` | helper version and which sets are enabled | none |

**Write set** (shipped from R3). It is enabled only when the write-set sudoers line is installed; the helper refuses write subcommands unless invoked through it (see below):

| Subcommand | Purpose | Restriction (validated inside the script) |
|---|---|---|
| `write-config <path>` | atomic write from stdin (FR-1103) | path must be in a config directory; the file name must end in `.conf` unless the file already exists |
| `link-site <name>` / `unlink-site <name>` | manage `sites-enabled` symlink | name must exist in `sites-available` |
| `backup <change-id> <paths…>` / `restore <change-id>` | FR-1105 | paths as for `write-config`; change-id must match `^[a-z0-9_-]{8,64}$` |
| `reload` | `systemctl reload nginx` | none |
| `restart` | `systemctl restart nginx` | none |
| `acme-probe <token>` | write and later delete a probe file in `/var/www/vnm-acme/.well-known/acme-challenge/` (FR-902) | token must match `^[A-Za-z0-9_-]{16,64}$` |
| `certbot-certonly <domain…>` | FR-903; webroot and deploy hook are fixed inside the script | domains must match a `server_name` |

```text
# /etc/sudoers.d/vnm — read set (R1/R2)
vnm ALL=(root) NOPASSWD: /usr/local/sbin/vnm-helper read *
# add for the write set (R3+)
vnm ALL=(root) NOPASSWD: /usr/local/sbin/vnm-helper write *
```

The helper's first argument is the set (`read` or `write`), then the subcommand. Each set is granted by its own sudoers line, so a read-only beta user never grants write privileges. This is the one place where a sudoers wildcard is safe: the helper itself validates every argument.

Wildcard sudoers rules on general tools (e.g. `/usr/bin/cat /var/log/nginx/*`) MUST NOT be used; arguments such as `../../etc/shadow` satisfy them. The helper MUST resolve paths with `realpath -e` before checking them.

**Implementation rules for the helper:**
- POSIX-compatible bash with `set -euo pipefail`
- no `eval`, and no unquoted expansion
- every argument checked against a fixed pattern before use
- file contents only ever arrive on stdin
- `shellcheck` and bats tests run in CI

**Sudo and Root modes use the same code.** In Interactive sudo and Root modes, nothing is installed. VNM streams its bundled copy of the helper for each operation, `sudo -S bash -s -- <set> <subcommand> <args…>` (without `sudo` for root), so there is one code path, one set of validations and one bats suite. The sudo password is written to `sudo -S` on stdin before the script. `requiretty` needs a PTY-allocated channel, and sudo "lecture" output is detected and ignored. The streamed copy's version must equal the bundled version.

## 11.4 SSH host verification

See FR-103. Fingerprint changes block the connection until the operator explicitly re-trusts after viewing old and new fingerprints.

## 11.5 Credentials

- Prefer SSH keys; password authentication is supported but flagged.
- Encrypt stored credentials at rest (libsodium `secretbox`) with a master key that is never stored in the database. By default the key comes from a **key file**, mounted as a Docker secret at `/run/secrets/vnm_master_key`. An environment variable is supported but discouraged, because env vars are visible in `docker inspect`.
- Never send private keys or passwords back to the browser after entry.
- Never write credentials to application logs, audit records or error reports (enforced by a log redaction layer and a test).
- One-click credential deletion (FR-105).

## 11.6 Command execution

The backend MUST NOT build shell commands by string-concatenating user input. Every remote operation is either a fixed command from an allowlist or a helper subcommand with validated arguments; file contents are passed over stdin.

## 11.7 VNM application security

- Local operator accounts with Argon2id password hashing and secure, HTTP-only session cookies.
- CSRF protection on all state-changing requests.
- VNM binds to `127.0.0.1` by default; exposing it on a network requires an explicit setting and shows a warning recommending a reverse proxy with TLS.

---

# 12. Non-Functional Requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-101 | Performance | Full discovery completes in < 30 s on a server with ≤ 50 config files and ≤ 100 server blocks, over a 100 ms RTT link |
| NFR-102 | Performance | Parsing + normalizing 100 server blocks takes < 1 s on the VNM host |
| NFR-103 | Performance | Change pipeline (excluding certificate issuance) completes in < 20 s |
| NFR-201 | Reliability | Reuse one SSH connection per server per session; max 2 concurrent channels per server |
| NFR-202 | Reliability | Reconnect automatically on dropped SSH connection; a change in progress is never left half-applied (backup restore on reconnect if state is unknown) |
| NFR-203 | Reliability | Every remote command has a timeout (default 20 s; log tail streams excluded) |
| NFR-301 | Safety | Zero reloads of a configuration that failed `nginx -t` (tested) |
| NFR-302 | Safety | Zero unintended byte changes outside patched spans (G1, tested) |
| NFR-401 | Security | No credential ever appears in logs, API responses or the browser after entry (tested) |
| NFR-402 | Security | All dependencies scanned in CI; no known critical vulnerabilities at release |
| NFR-501 | Usability | A primary-persona user can connect a server and add a reverse proxy in < 10 minutes without documentation |
| NFR-502 | Usability | Every error message states what happened, whether anything changed on the server, and what to do next |
| NFR-503 | Accessibility | Keyboard navigable; WCAG 2.1 AA colour contrast; status never conveyed by colour alone |
| NFR-601 | Maintainability | ≥ 90% line coverage for `nginx-parser` and `nginx-model` packages; ≥ 70% overall |
| NFR-602 | Portability | VNM starts with a single `docker compose up` |
| NFR-701 | Observability | Structured JSON logs with request/change IDs and redaction |

---

# 13. Technical Architecture

## 13.1 Components

```text
                         Browser
                            │  HTTP on 127.0.0.1 by default; HTTPS via reverse proxy if exposed (11.7)
                            ▼
                  ┌───────────────────┐
                  │  apps/web          │  Next.js + React + TypeScript
                  │  (UI only, no      │  Tailwind, React Flow (topology),
                  │   credentials)     │  Monaco (Advanced Mode)
                  └─────────┬─────────┘
                            │ REST + Server-Sent Events (log tail, pipeline progress)
                            ▼
                  ┌──────────────────────────────────────────┐
                  │  apps/api   (Fastify + TypeScript)        │
                  │                                          │
                  │  auth        operators, sessions          │
                  │  servers     CRUD, credentials (encrypted)│
                  │  discovery   runs probes → snapshot        │
                  │  nginx       parse, normalize, classify    │
                  │  changes     patch, preview, pipeline      │
                  │  ssl         preflight, certbot            │
                  │  logs        read/tail/filter              │
                  │  audit       history, restore              │
                  └───────┬───────────────────┬──────────────┘
                          │                   │
                   SQLite (Drizzle)     packages/ssh (ssh2)
                                              │ SSH
                                              ▼
                                  ┌────────────────────────┐
                                  │  Existing VPS           │
                                  │  Nginx · apps · certs   │
                                  │  vnm-helper (optional)  │
                                  └────────────────────────┘
```

## 13.2 Repository structure (pnpm monorepo)

```text
vnm/
├── apps/
│   ├── web/                    Next.js UI
│   └── api/                    Fastify API
├── packages/
│   ├── shared/                 Types, zod schemas, API contracts
│   ├── ssh/                    Connection pool, command runner, host-key store, access-mode detection
│   ├── probes/                 Discovery commands + parsers (system, network, apps)
│   ├── nginx-parser/           Lossless tokenizer + CST + serializer (G3)
│   ├── nginx-model/            Normalizer, classifier, patch engine, semantic diff (G1, G2, G4)
│   └── pipeline/               Lock, drift, backup, write, test, reload, health checks, rollback
├── helper/
│   └── vnm-helper.sh           Root helper script + tests (bats)
├── fixtures/
│   ├── configs/                ≥ 30 real-world nginx config trees (parser corpus)
│   └── lab/                    Docker Compose "fixture lab" of SSH-able servers (Section 14.3)
├── docs/
│   ├── PRD.md                  This document
│   ├── adr/                    Architecture decision records
│   └── stories/                One file per user story in progress (optional)
├── CLAUDE.md                   Instructions for Claude Code (Section 17)
└── docker-compose.yml          VNM itself
```

**Dependency rule:** `nginx-parser` depends on nothing. `nginx-model` depends only on `nginx-parser` and `shared`. Neither may import `ssh`. This keeps the most critical code pure and fully unit-testable.

## 13.3 Core data model

| Entity | Key fields |
|---|---|
| `Operator` | id, name, email, passwordHash |
| `Server` | id, name, host, port, username, accessMode, osInfo, createdAt |
| `Credential` | serverId, type (key/password), encryptedSecret, encryptedPassphrase |
| `HostKey` | serverId, algorithm, fingerprintSha256, trustedAt, trustedBy |
| `DiscoverySnapshot` | id, serverId, startedAt, finishedAt, mode (nginx-T / file-walk), rawOutputs (JSON), result (JSON), fileHashes (JSON) |
| `Change` | id, serverId, operatorId, type, summary, patch (JSON), diff, status, steps (JSON), snapshotId, createdAt |
| `Backup` | changeId, serverId, remotePath, files (JSON: path, hash, owner, mode), createdFiles (JSON) |
| `Lock` | serverId, changeId, operatorId, acquiredAt, expiresAt |
| `AuditEvent` | id, changeId, operatorId, serverId, event, detail (JSON), at |

Websites and routes are **derived** from the latest snapshot's CST at request time, not stored as editable records.

## 13.4 Key internal interfaces

```ts
// packages/nginx-parser
parse(files: Record<string, string>): ParsedConfig        // CST per file
serialize(file: FileCST): string                          // must equal original when unmodified (G3)

// packages/nginx-model
normalize(config: ParsedConfig): NormalizedModel          // websites, routes, ssl, redirects
classify(block: ServerBlockNode): ManagementLevel
applyPatch(config: ParsedConfig, patch: Patch): PatchResult   // throws on unsupported nodes (G2)
semanticDiff(before: NormalizedModel, after: NormalizedModel): ModelDiff   // G4

// packages/pipeline
runChange(serverId: string, patch: Patch, operator: Operator): AsyncIterable<PipelineEvent>
```

---

# 14. Test Strategy

## 14.1 Test levels

| Level | Tooling | Scope |
|---|---|---|
| Unit | Vitest | Parser, model, patch engine, probe output parsers, helper path validation |
| Property / round-trip | Vitest + fast-check | G3 on every corpus file and on generated configs; patch locality (G1) |
| Integration | Vitest against the fixture lab | SSH, discovery, pipeline, rollback on real Nginx |
| End-to-end | Playwright | User journeys through the UI against the fixture lab |
| Helper | bats | Every helper subcommand, including path-traversal attempts |
| Security | Custom tests + CI scanner | Credential redaction, command-injection attempts, CSRF |

## 14.2 Parser corpus (`fixtures/configs/`)

At least 30 configuration trees, including:

- Debian default (`sites-available` + `sites-enabled`)
- `conf.d`-only layout
- custom include directories and glob includes
- certbot-modified configs (`# managed by Certbot`)
- `upstream` blocks with multiple servers
- `map`, `if`, regex locations, named locations, nested locations
- variables in `proxy_pass`
- IPv6 listens, `default_server`, `http2`, `proxy_protocol`
- comments everywhere (end-of-line, inside blocks, commented-out directives)
- tabs vs spaces, CRLF line endings, UTF-8 BOM, UTF-8 comments, quoted strings with escapes
- `*_by_lua_block { … }` bodies containing Lua code with braces and strings (kept byte-exact as opaque text)
- snippets included inside `server`/`location` blocks, and directives inherited from `http {}`
- very large files (1,000+ lines)
- intentionally broken configs (unbalanced braces, missing semicolons)

Sources: anonymized configs from real servers (with permission) and public examples. Record the source of every file in `fixtures/configs/SOURCES.md`.

## 14.3 Fixture lab (`fixtures/lab/`)

A Docker Compose environment of disposable "VPSs", each running `sshd` and a real Nginx, used by integration and E2E tests. **No test ever touches a real server.**

| Lab server | Scenario |
|---|---|
| `lab-debian` | Ubuntu 24.04, `sites-available/enabled`, 3 reverse proxies, 1 static site, 1 disabled site |
| `lab-confd` | Debian 12, `conf.d` layout only |
| `lab-custom` | Custom include paths (`/opt/nginx/vhosts/*.conf`), snippets |
| `lab-certbot` | Certbot-style blocks with self-signed certificates in `/etc/letsencrypt/live/` |
| `lab-complex` | `upstream`, `map`, `if`, regex locations, variables, shared snippets, `*_by_lua_block` (as text) — partially managed blocks; plus health-check edge cases: a site that answers 401/404, a `listen <specific-ip>:443`, a `proxy_protocol` listener and a `deny 127.0.0.1` site |
| `lab-messy` | Duplicate `server_name`, dead proxy targets, expired certificate |
| `lab-docker` | Nginx only inside a container → must be detected as read-only |
| `lab-panel` | Panel marker directories → read-only |
| `lab-no-nginx` | Nginx not installed |
| `lab-stopped` | Nginx installed but stopped |
| `lab-readonly-user` | SSH user without sudo → Read-only mode |
| `lab-helper` | Helper installed → Helper mode |

Each lab server includes small backend apps (e.g. a tiny HTTP server on :3000 and :4000) so proxy health checks are real.

---

# 15. Success Metrics

| Metric | Target at MVP release |
|---|---|
| Round-trip identity (G3) on parser corpus | 100% |
| `server` blocks classified Managed or Partially managed | ≥ 80% of corpus **and** ≥ 80% on R2/R4 beta servers |
| Auto-rollbacks later judged false positives (healthy change rolled back) | ≤ 1 in lab failure-injection runs; tracked in beta |
| Invalid configurations reloaded | 0 |
| Unintended byte changes outside patches | 0 |
| Discovery success on beta servers | ≥ 90% of real servers produce a usable model |
| Time from "Add server" to first working reverse proxy | < 10 min (median, primary persona) |
| Auto-rollback correctness | 100% of injected failures in the fixture lab end in a verified-good state |
| Beta users who say they would use it on production | ≥ 3 of 5 |

---

# 16. Agile Delivery Plan

## 16.1 Method

The product is delivered with **Scrum**, adapted for a small team building with an AI coding assistant.

| Element | Setting |
|---|---|
| Sprint length | **1 week** (Mon–Fri). Short sprints give fast feedback while the parser and pipeline are still being proven. |
| Planned capacity | 20 story points per sprint at the start; **no sprint is planned above 20**. Recalibrate from actual velocity after Sprint 2. If the team is effectively one developer plus Claude, with mandatory human review of the critical packages, expect about 16 points per sprint and re-forecast the roadmap then. |
| Backlog tool | GitHub Issues + GitHub Projects board |
| Board columns | Backlog → Ready → In progress → Review → Done |
| Branching | Trunk-based; one short-lived branch per story, named `US-303-lossless-parser` |
| Commits / PRs | Prefix with the story ID: `US-303: add CST serializer` |
| Estimation | Fibonacci story points (1, 2, 3, 5, 8, 13). Anything larger than 13 must be split. |
| Priority | MoSCoW: Must / Should / Could |

### Roles

| Role | Who | Responsibility |
|---|---|---|
| Product Owner | Vishnu | Owns this PRD and backlog order; accepts or rejects stories at review |
| Scrum Master | Vishnu (rotating if the team grows) | Runs ceremonies, removes blockers, guards the Definition of Done |
| Development team | Developers + Claude Code | Build, test and demo increments |

### Ceremonies

| Ceremony | When | Length | Output |
|---|---|---|---|
| Sprint planning | Monday | 45 min | Sprint goal + committed stories moved to "Ready" |
| Daily check-in | Each day | 10 min (async note is fine) | Yesterday / today / blockers, in the sprint issue |
| Backlog refinement | Wednesday | 30 min | Next sprint's stories meet the Definition of Ready |
| Sprint review | Friday | 30 min | Live demo **against the fixture lab**; PO accepts/rejects each story |
| Retrospective | Friday | 15 min | One improvement action for next sprint, recorded in `docs/retros.md` |

## 16.2 Definition of Ready

A story may enter a sprint only when:

- it has a user-story statement and numbered acceptance criteria
- it is estimated at ≤ 13 points
- dependencies are Done or planned earlier in the same sprint
- the fixture-lab scenario used to test it exists or is part of the story
- any UI has at least a rough sketch (text wireframe is enough)

## 16.3 Definition of Done

A story is Done only when:

- all acceptance criteria pass and are covered by automated tests
- unit tests pass; parser/model coverage thresholds (NFR-601) still met
- G3 round-trip test passes on the full corpus (for any change touching `nginx-parser` or `nginx-model`)
- integration tests pass against the fixture lab (for anything touching SSH or the pipeline)
- no credential appears in logs (redaction test green)
- code reviewed (by a human, or by a second Claude session with the review checklist in Section 17.4, followed by a human skim)
- demoed at sprint review and accepted by the Product Owner
- docs updated if behaviour changed (this PRD, `CLAUDE.md`, or ADRs)

## 16.4 Release Roadmap

The releases follow the product's three stages: **Connect → Read → Edit**, then SSL and hardening.

| Release | After sprint | Name | What a user can do | Status on real servers |
|---|---|---|---|---|
| R0 | 0 | Foundation | Nothing user-facing; repo, CI, fixture lab, VNM login | — |
| **R1** | 2 | **Connect** | Add servers securely, verify host keys, see system info and ports | Safe (read-only) |
| **R2** | 7 | **Read** (read-only beta) | See every website, route, target, certificate and log, across different Nginx layouts | Safe (read-only; helper read set only) — **first real-user beta** |
| **R3** | 13 | **Edit** (edit beta) | Change proxy targets, add/remove routes, create/delete websites, Advanced Mode — all with backup, validation and rollback | Lab + opt-in beta servers only |
| **R4** | 16 | **MVP** | Everything above + HTTPS/Let's Encrypt + hardening | Production-ready |

**Why this order:** the read-only product (R2) is useful on its own and carries no risk, so it can reach real users early. Real servers will reveal parser and discovery gaps before any editing code exists.

**Why 16 sprints, not 12 (v1.1):** v1.0 planned S4–S8 at 23–24 points, above the stated capacity, and had no buffer for R2 beta findings. v1.1 caps every sprint at 20, adds the stories the review found missing, and reserves S13 for beta findings before editing reaches real servers.

## 16.5 Epics

| Epic | Name | Stage | Releases |
|---|---|---|---|
| E0 | Foundation & fixture lab | — | R0 |
| E1 | Server connection | Connect | R1 |
| E2 | System & application discovery | Connect / Read | R1, R2 |
| E3 | Nginx discovery & parsing | Read | R2 |
| E4 | Visualization & logs | Read | R2 |
| E5 | Safe change engine | Edit | R3 |
| E6 | Website editing | Edit | R3 |
| E7 | SSL / HTTPS | Edit | R4 |
| E8 | Hardening & beta | — | R4 |

## 16.6 Product Backlog

Format: **ID · Title · Points · Priority · Sprint**, then the story and acceptance criteria (AC). FR references link to Section 10.

### E0 — Foundation & fixture lab

**TS-01 · Monorepo, lint, CI · 3 · Must · S0**
As a developer, I want a working monorepo with CI so every story starts from a green build.
- AC1: pnpm workspace with the structure in 13.2; `pnpm test`, `pnpm lint`, `pnpm typecheck` run from root.
- AC2: GitHub Actions runs lint, typecheck, unit tests, dependency scan, `shellcheck` and coverage thresholds (NFR-601) on every PR.
- AC3: Playwright is set up with one smoke E2E test (login page renders), so later stories can meet the Definition of Done.

**TS-02 · VNM stack & operator login · 5 · Must · S0**
As an operator, I want to start VNM with one command and log in, so the product is usable locally.
- AC1: `docker compose up` starts web + api + SQLite volume, bound to `127.0.0.1` (NFR-602, 11.7).
- AC2: first-run screen creates the first operator; later logins use Argon2id-hashed passwords and HTTP-only session cookies.
- AC3: CSRF protection on state-changing routes, with a test.

**TS-03 · Fixture lab (first 4 servers) · 8 · Must · S0**
As a developer, I want disposable SSH-able Nginx servers so nothing is ever tested on a real VPS.
- AC1: `fixtures/lab` Compose file starts `lab-debian`, `lab-confd`, `lab-no-nginx`, `lab-readonly-user` (14.3), each with sshd and a known key.
- AC2: `lab-debian` includes backend apps on :3000 and :4000.
- AC3: `pnpm lab:up` / `pnpm lab:reset` restore every lab server to its initial state in < 60 s.

**TS-04 · CLAUDE.md & conventions · 1 · Must · S0**
- AC1: `CLAUDE.md` exists with the content in 17.2; ADR template in `docs/adr/`.

**TS-05 · Parser corpus seed · 3 · Must · S0**
- AC1: ≥ 10 config trees in `fixtures/configs/` covering the first 6 bullet types in 14.2, sources recorded.

**TS-06 · Fixture lab expansion · 5 · Must · S5**
- AC1: remaining lab servers from 14.3 added (`lab-custom`, `lab-certbot`, `lab-complex`, `lab-messy`, `lab-docker`, `lab-panel`, `lab-stopped`, `lab-helper`).
- AC2: parser corpus reaches ≥ 30 config trees.

**TS-07 · Write-path spike · 3 · Must · S3**
As a developer, I want to test the riskiest write-path assumptions early, long before the walking skeleton (US-601).
- AC1: throwaway script against `lab-debian` (as root): read file bytes → hash → write temp file + `rename` → `nginx -t` → reload → detect reload success (FR-1107 signals) → restore.
- AC2: findings recorded in an ADR, covering at least: owner and mode preserved across `rename`, `nginx -T` bytes vs disk bytes, reload-failure detection after `nginx -t` passes, and FR-410 detection.
- AC3: the spike code is deleted, not merged into `packages/pipeline`.

### E1 — Server connection

**US-101 · Add a server with an SSH key · 5 · Must · S1** (FR-101, FR-102)
As a developer, I want to add my VPS with an SSH key so VNM can inspect it.
- AC1: form accepts name, host, port (default 22), username, private key (paste or file) and optional passphrase.
- AC2: invalid key format is rejected before any connection attempt, with a clear message.
- AC3: after saving, the key is never returned by any API response.

**US-102 · Add a server with a password · 2 · Must · S1** (FR-102)
- AC1: password auth works against `lab-debian`.
- AC2: UI shows "SSH keys are recommended" with a link to instructions.

**US-103 · Verify the server's host key · 5 · Must · S1** (FR-103)
As a user, I want to confirm the server's identity so I'm not connecting to an impostor.
- AC1: first connection shows the SHA-256 fingerprint; nothing else runs until the user confirms.
- AC2: given a stored fingerprint, when the lab server's host key is regenerated, the connection is blocked and both fingerprints are shown.
- AC3: re-trust requires explicit confirmation and is recorded in the audit log.

**US-104 · Test connection & detect access mode · 5 · Must · S1** (FR-104, 11.2)
- AC1: result shows reachability, auth, host key and access mode as separate lines.
- AC2: `lab-readonly-user` → Read-only; a sudo-capable user → Interactive sudo; `root` → Root (flagged).
- AC3: unreachable host, wrong port, wrong password and wrong key each produce a distinct message (NFR-502).

**US-105 · Edit and delete servers · 2 · Must · S2** (FR-105)
- AC1: deleting a server removes credential, host key and snapshots from the database (verified by test).

**US-106 · Helper read set & guided install · 5 · Must · S2** (11.3)
As a sysadmin, I want to grant VNM exactly the privileges it needs, and read what I'm installing.
- AC1: `helper/vnm-helper.sh` implements the 11.3 **read set**, using `realpath -e` validation and the config-directory rules.
- AC2: bats tests prove path traversal (`../`, symlinks out of config directories) is rejected for every path-taking subcommand; `write` subcommands are refused.
- AC3: onboarding screen shows the full script, the read-set sudoers line and copy buttons; VNM never installs it itself.
- AC4: `lab-helper` is detected as Helper mode (read set); helper version mismatch shows an upgrade prompt.
- AC5: in Interactive sudo and Root modes, the same read subcommands run by streaming the bundled script (`sudo -S bash -s`), and the same bats cases pass through that path.

**US-107 · Encrypted credential storage & redacting logger · 3 · Must · S1** (11.5, NFR-701)
- AC1: secrets encrypted with libsodium `secretbox`; the master key comes from a key file (default) or env var, and VNM refuses to start without it.
- AC2: a test scans logs and API responses for every test secret and fails if any appears (NFR-401).
- AC3: structured JSON logger with request IDs and a redaction layer; all packages log through it.

**US-109 · Manage operators · 2 · Must · S2** (D2)
- AC1: a logged-in operator can add, disable and remove other operators; the last active operator can't be removed.
- AC2: audit records show the operator's name even after they are disabled.

### E2 — System & application discovery

**US-201 · See system information · 3 · Must · S2** (FR-201)
- AC1: dashboard shows hostname, OS, kernel, arch, CPU, memory, disk, uptime for `lab-debian`.
- AC2: a failing command shows "not available (reason)" and discovery continues (FR-202).

**US-202 · See listening ports · 3 · Must · S2** (FR-201)
- AC1: list of TCP/UDP listeners with address and port; process names shown when the access mode allows, otherwise "requires elevated access".

**US-203 · See detected applications · 5 · Should · S6** (FR-301, FR-302)
- AC1: Node.js, Python, PM2 and Docker detected on lab servers where present, linked to their ports.
- AC2: no management buttons exist for applications.

**US-204 · Discovery snapshots & refresh · 3 · Must · S2** (FR-203)
- AC1: each run is stored immutably with raw outputs; "Refresh" creates a new snapshot.
- AC2: every command respects NFR-203 timeouts; total run meets NFR-101 on `lab-debian`.

### E3 — Nginx discovery & parsing

**US-301 · Detect Nginx · 3 · Must · S3** (FR-401)
- AC1: installed / running / version / binary / conf path / modules shown for `lab-debian`.
- AC2: `lab-no-nginx` shows "Nginx not installed"; `lab-stopped` shows "Installed, not running".

**US-302 · Read effective configuration · 3 · Must · S3** (FR-402)
- AC1: `nginx -T` output gives the loaded-file list and include graph with correct paths for `lab-debian` and `lab-confd`.
- AC2: file contents come from `read-config` (disk bytes), and their hashes are stored in the snapshot (for FR-1102).
- AC3: FR-410: touching a config file on `lab-debian` without reloading shows the "differs from running configuration" banner.

**US-303 · Lossless tokenizer · 5 · Must · S3** (10.6.1, G3)
As a sysadmin, I want VNM to read my configuration without changing a single byte of it.
- AC1: tokenizer handles comments, quoted strings with escapes, variables, `{ } ;`, CRLF, tabs, UTF-8 and a UTF-8 BOM.
- AC2: `*_by_lua_block` bodies are captured as one opaque token, byte-exact.
- AC3: concatenating all tokens reproduces the input byte-for-byte for every corpus file.

**US-312 · CST & serializer · 5 · Must · S3** (10.6.1, G3)
- AC1: CST keeps offsets, whitespace and comments for every node.
- AC2: `serialize(parse(x)) === x` for every file in the corpus (G3); `pnpm test:roundtrip` runs this.
- AC3: `include` directives inside blocks are resolved into the tree with cross-file source references (10.6.2).

**US-313 · Parser robustness & performance · 3 · Must · S4** (G3, NFR-102)
- AC1: G3 holds for 1,000 generated configs (fast-check property test).
- AC2: broken configs produce a parse error with file and line, never a crash.
- AC3: parses 100 server blocks in < 1 s (NFR-102).

**US-304 · File-walk fallback · 5 · Must · S5** (FR-403)
- AC1: on `lab-readonly-user`, configuration is discovered by following `include` directives and globs from the main config.
- AC2: results are labelled "lower confidence" and every block is classified Read-only.

**US-305 · Normalized model · 8 · Must · S4** (FR-406, 10.5)
- AC1: for each server block: domains, listens (incl. IPv6, ssl, http2, default_server), SSL paths, locations with match type, proxy targets (with `upstream` resolution), root/alias, redirects, log paths.
- AC2: every model element links back to its CST node (FR-502).
- AC3: blocks are grouped into Websites by the FR-801 rules, including the `example.com www.example.com` / `example.com` overlap case, and wildcard names are never grouped.
- AC4: inherited directives are shown with "inherited from `<file>:<line>`"; directives from included snippets carry their own source.
- AC5: snapshot-tested against expected JSON for every lab server available in S4; lab servers added in TS-06 get expected JSON in S5.

**US-306 · Management-level classification · 5 · Must · S4** (10.6.2)
- AC1: each block is Managed / Partially managed / Read-only with a list of reasons (e.g. "uses `if` at line 14").
- AC2: certbot-marked blocks are Partially managed; blocks with directives from an included snippet are "Partially managed (shared snippet)" and list the other blocks that use it.
- AC3: corpus report shows the percentage per level (feeds success metric in Section 15).

**US-307 · Detect read-only environments · 3 · Must · S5** (FR-404)
- AC1: `lab-docker` and `lab-panel` are detected, shown with a banner explaining why editing is disabled.

**US-308 · Show disabled websites · 2 · Must · S4** (FR-405)
- AC1: a file in `sites-available` without a `sites-enabled` link appears as "Disabled" on `lab-debian`.

**US-309 · Configuration issues report · 3 · Should · S6** (FR-407)
- AC1: on `lab-messy`: duplicate `server_name`, dead proxy target and expired certificate are each reported with file and line.
- AC2: nothing is changed on the server.

**US-310 · SSL certificate details · 5 · Must · S5** (FR-408, FR-409)
- AC1: issuer, SANs, validity dates, days remaining and domain coverage shown for `lab-certbot`.
- AC2: private keys are never read or transferred (helper `read-cert` test).
- AC3: certbot timer/cron detected where present.

**US-704 · Certificate expiry alerts · 2 · Must · S5** (FR-701, FR-901) — *moved from E7 in v1.1: it's read-only and the S6 dashboard needs it*
- AC1: alerts at ≤ 30, ≤ 14 and ≤ 7 days by default (three configurable thresholds: expiring, soon, critical), shown on dashboard and website detail.

**US-311 · Link proxy targets to applications · 3 · Should · S7** (FR-702)
- AC1: `127.0.0.1:3000` on `lab-debian` shows the owning process; a non-listening target shows ⚠.

### E4 — Visualization & logs

**US-401 · Server dashboard · 5 · Must · S6** (FR-701, FR-703)
- AC1: dashboard matches the layout in FR-701 for `lab-debian`, including alerts.

**US-402 · Website list and detail · 5 · Must · S6** (FR-801)
- AC1: list shows domain, type, HTTPS, target, status, management level.
- AC2: detail page shows routes, SSL, source file and line range, and classification reasons.

**US-403 · Topology view · 5 · Must · S7** (FR-702)
- AC1: Internet → Nginx → Domain → Route → Target graph renders for every lab server; clicking a node opens its detail.
- AC2: readable with keyboard navigation and without relying on colour (NFR-503).

**US-404 · Raw configuration viewer · 3 · Must · S7** (FR-1002, read-only part)
- AC1: any discovered file can be viewed with syntax highlighting; selecting a website highlights its lines.

**US-405 · Logs viewer · 8 · Must · S7** (10.12)
- AC1: last 1,000 lines of access/error logs per website; live tail via SSE.
- AC2: filters by status, time and level work for the default `combined` format; custom formats fall back to text search.
- AC3: files > 10 MB are never fully downloaded (FR-1202).

**US-406 · Beta onboarding guide · 2 · Must · S4** (US-804 subset)
- AC1: in-app first-run guide covers read-only vs helper (read set) modes, the helper and its sudoers line, host key verification, and "VNM changes nothing on your server in this release".
- AC2: it states what a beta user is asked to share and how (US-407).

**US-407 · Anonymized config export · 2 · Must · S6** (Q2 — resolved in v1.1)
As a beta user, I want to send a config that VNM misread without leaking my domains or IPs.
- AC1: "Export for VNM team" on a server produces an archive of the discovered config files. Domains, IPs, paths under `/home`, and certificate paths are replaced with consistent placeholders, and the replacement runs on the CST so G3 still holds on the output.
- AC2: the user sees the anonymized files before anything is saved; nothing is sent automatically.

> **Release R2 — Read-only beta (after S7).** Invite 3–5 users to connect real servers using the helper **read set** only. Collect every config that fails to parse or classify (US-407), add it to the corpus, and fix before R3. S13 is reserved for this.

### E5 — Safe change engine

**US-108 · Helper write set · 5 · Must · S8** (11.3)
- AC1: the 11.3 **write set** is implemented; it is refused unless invoked through the write-set sudoers line.
- AC2: bats tests: `write-config` into `sites-available/` succeeds when `sites-enabled/` links into it, and fails for any path outside the config directories (including via symlinks); `.conf` rule enforced; malformed change IDs rejected.
- AC3: onboarding shows the extra sudoers line as a separate, optional step; `self-version` reports which sets are enabled, and the UI hides editing when the write set is missing.
- AC4: the same subcommands work in Interactive sudo and Root modes through the streamed script.

**US-501 · Patch engine · 8 · Must · S8** (10.6.3, G1, G2)
- AC1: `setArgs`, `insertDirective`, `removeDirective`, `insertBlock`, `removeBlock` implemented on the CST.
- AC2: property test: after any patch, bytes outside patched spans are identical (G1).
- AC3: patching an unsupported node, a directive from an included snippet, or an inherited directive throws; no output is produced (G2, 10.6.2).
- AC4: inserted lines match the block's indentation style.

**US-502 · Server lock · 2 · Must · S8** (FR-1101)
- AC1: a second change on the same server is refused with "Change in progress by <user>".
- AC2: the lock is taken on confirmation, not while the preview is open; a lock from a pipeline that stopped reporting progress expires after 10 min, and a running pipeline renews it.

**US-503 · Backup and restore · 5 · Must · S8** (FR-1105)
- AC1: files are copied to `/var/lib/vnm/backups/<change-id>/` with owner, group and mode preserved.
- AC2: restore brings files back byte-identical and removes files/symlinks the change created.
- AC3: last 20 backups retained per server.

**US-504 · Atomic write & validation · 3 · Must · S9** (FR-1103, FR-1106)
- AC1: writes use temp-file + rename; owner and mode preserved.
- AC2: when `nginx -t` fails, the backup is restored, `nginx -t` passes again, and Nginx is not reloaded (NFR-301 test).
- AC3: the `nginx -t` error is shown with file and line.

**US-505 · Verified reload · 3 · Must · S9** (FR-1107)
- AC1: success requires same master PID, new worker PIDs and no new `[emerg]` log lines, using the server's clock.
- AC2: injected failure (unreadable certificate after `nginx -t`) is detected, restored and reloaded.

**US-506 · Health baseline, checks & auto-rollback · 8 · Must · S10** (FR-1108, FR-1109)
- AC1: the baseline is recorded before backup; all checks in the FR-1108 table run with the specified vantage points.
- AC2: breaking a previously healthy domain triggers auto-rollback, and the restored state passes all checks.
- AC3: an unreachable backend produces a warning, not a rollback.
- AC4: no false rollback on lab sites that return 401/403/404, listen on a specific non-loopback IP, use `proxy_protocol`, or `deny` localhost; skipped checks are listed with a reason.
- AC5: every injected failure in the lab ends in a verified-good state (success metric).

**US-507 · Drift detection · 3 · Must · S9** (FR-1102)
- AC1: editing a file over SSH after discovery causes the change to be refused, the drift to be shown, and a fresh preview offered.
- AC2: editing a file over SSH **while the preview is open** is caught by the second check after the lock is taken.

**US-508 · Change preview & intent verification · 5 · Must · S9** (FR-1104, G4, FR-410)
- AC1: preview shows plain-language summary, files, diff and warnings, including unreloaded on-disk changes (FR-410) that need acknowledgement.
- AC2: after writing, semantic diff of old vs new model must equal the requested change; otherwise the backup is restored, and neither `nginx -t` nor reload runs.

**US-509 · Audit history & restore · 5 · Must · S10** (10.14)
- AC1: every attempt is recorded with steps and final status.
- AC2: "Restore" creates a new change through the full pipeline.

**US-511 · SSH resilience & interrupted-change recovery · 5 · Must · S10** (NFR-201, NFR-202)
- AC1: one pooled SSH connection per server per session, with at most 2 concurrent channels.
- AC2: a dropped connection reconnects automatically (host key re-verified).
- AC3: killing the SSH connection or the API process at each pipeline step in the lab leaves the server in a verified-good state after recovery. When the state is unknown, the backup is restored and `nginx -t` + reload + health checks run.
- AC4: closing the browser mid-change doesn't stop the pipeline; reopening reattaches to progress or shows the result.

**US-510 · Reload / restart controls · 2 · Should · S11** (10.13)
- AC1: reload and restart available with explanation; restart requires typing the server name; no stop button.

### E6 — Website editing

**US-601 · Change a proxy target (walking skeleton) · 5 · Must · S9** (FR-803)
As a developer, I want to point `api.example.com` from :3000 to :4000 without editing files.
- AC1: on `lab-debian`, changing the target runs drift check → lock → backup → write → verify intent → `nginx -t` → verified reload, and the domain serves the :4000 app.
- AC2: this runs behind a feature flag, lab servers only, until US-506 and US-511 (S10) complete the pipeline.

**US-602 · Add, edit and remove routes · 5 · Must · S11** (FR-803)
- AC1: add `/admin` → `127.0.0.1:4000` to an existing website; edit its target; remove it — each through the pipeline.
- AC2: partially managed blocks allow route changes while unsupported directives stay byte-identical.

**US-603 · Create a reverse-proxy website · 8 · Must · S11** (FR-802, 10.6.5)
- AC1: new file placed according to the discovered layout (`sites-available` + link, or `conf.d`, or user-chosen directory).
- AC2: duplicate `server_name` on the same port is blocked before preview.
- AC3: works on `lab-debian`, `lab-confd` and `lab-custom`.

**US-604 · Create a static website · 3 · Must · S11**
- AC1: root directory must exist and be readable by the Nginx user (checked with helper `stat`), otherwise a warning is shown before apply.

**US-605 · Redirects and HTTP → HTTPS · 5 · Must · S12**
- AC1: create a redirect website with 301/302; enable/disable HTTP → HTTPS on an HTTPS website.
- AC2: health check confirms the redirect status code and `Location` header.

**US-606 · Delete, enable and disable websites · 5 · Must · S12**
- AC1: delete requires typing the domain. Per FR-805, Partially managed websites can be deleted or disabled because only whole files and links are removed.
- AC2: enable/disable uses `link-site` / `unlink-site` on `sites-enabled` layouts.

**US-607 · Advanced Mode editing · 8 · Should · S12** (FR-1002)
- AC1: raw edit of a file goes through preview, backup, validation, reload and health checks.
- AC2: after save the file is re-parsed and its management level recalculated.

**S13 · Buffer sprint (no new stories).** Fix parse, classification and discovery failures collected from the R2 beta (US-407 exports), add them to the corpus, and burn down review findings. Nothing new starts in S13.

> **Release R3 — Edit beta (after S13).** Editing enabled for beta users who opt in and install the write set, on non-critical servers first.

### E7 — SSL / HTTPS

**US-705 · ACME challenge location & compound changes · 3 · Must · S14** (FR-903, FR-906)
- AC1: the challenge location is inserted through the pipeline into port-80 blocks, including pure-redirect blocks (redirect moved into `location /`), and survives later edits.
- AC2: a compound change runs as numbered steps under one change ID; a failure at step N leaves steps 1…N-1 applied, reports it plainly, and offers Retry and Undo whole change.

**US-701 · HTTPS pre-flight checks · 5 · Must · S14** (FR-902)
- AC1: DNS, port-80 reachability (via `acme-probe`), challenge location and certbot presence each reported pass/fail with a fix suggestion.
- AC2: the port-80 result is labelled best effort when the VNM host and server share a private network.

**US-702 · Issue a Let's Encrypt certificate · 8 · Must · S14** (FR-903, FR-904)
- AC1: `certbot certonly --webroot -w /var/www/vnm-acme --deploy-hook "systemctl reload nginx"` via helper; tests use the Let's Encrypt staging environment only.
- AC2: certificate paths are patched into the website through the pipeline; HTTPS health check passes.
- AC3: `certbot --nginx` is never invoked, and the deploy hook is always present (test asserts the command allowlist).
- AC4: `certbot renew --dry-run` succeeds on the lab afterwards.

**US-703 · Enable HTTPS with an existing certificate · 5 · Must · S15**
- AC1: choose a discovered certificate; VNM warns if it does not cover the domain or is expired.

*(US-704 moved to E3, S5, in v1.1.)*

### E8 — Hardening & beta

**US-801 · Security test suite · 5 · Must · S15**
- AC1: command-injection attempts in every user input field fail; credential redaction test; CSRF test; helper traversal tests all green.

**US-802 · Performance verification · 3 · Must · S15**
- AC1: NFR-101, NFR-102 and NFR-103 measured and met on the lab with 100 ms added latency.

**US-803 · Production beta · 8 · Must · S16**
- AC1: ≥ 5 real servers connected by beta users; findings triaged; success metrics in Section 15 measured and reported.

**US-804 · Onboarding & user docs · 3 · Must · S15**
- AC1: extends US-406: first-run guide covers all access modes, both helper sets, host key verification, HTTPS/certbot, and what VNM will and won't change.

## 16.7 Sprint Plan

| Sprint | Goal | Stories | Points |
|---|---|---|---|
| S0 | Foundation: repo, login, fixture lab | TS-01, TS-02, TS-03, TS-04, TS-05 | 20 |
| S1 | Securely connect to a server | US-101, US-102, US-103, US-104, US-107 | 20 |
| S2 | Helper (read set) + system discovery → **R1 Connect** | US-105, US-106, US-109, US-201, US-202, US-204 | 18 |
| S3 | Read Nginx; tokenizer + CST; write-path spike | US-301, US-302, US-303, US-312, TS-07 | 19 |
| S4 | Normalized model and classification | US-313, US-305, US-306, US-308, US-406 | 20 |
| S5 | Full lab, file-walk, read-only envs, certificates | TS-06, US-304, US-307, US-310, US-704 | 20 |
| S6 | Dashboard, websites, issues, apps, export | US-203, US-309, US-401, US-402, US-407 | 20 |
| S7 | Topology, raw viewer, logs → **R2 Read-only beta** | US-311, US-403, US-404, US-405 | 19 |
| S8 | Write foundations | US-108, US-501, US-502, US-503 | 20 |
| S9 | First safe edit (walking skeleton) | US-504, US-505, US-507, US-508, US-601 | 19 |
| S10 | Complete the safety pipeline | US-506, US-509, US-511 | 18 |
| S11 | Create and edit websites | US-510, US-602, US-603, US-604 | 18 |
| S12 | Redirects, delete/enable, Advanced Mode; informal NFR-501 usability test at review | US-605, US-606, US-607 | 18 |
| S13 | **Buffer:** R2 beta findings → **R3 Edit beta** | — | — |
| S14 | HTTPS issuance | US-705, US-701, US-702 | 16 |
| S15 | Existing certs + hardening | US-703, US-801, US-802, US-804 | 16 |
| S16 | Production beta → **R4 MVP** (remaining capacity = buffer) | US-803 | 8 |

The plan is a forecast, not a commitment. The backlog is re-ordered at every refinement based on what the fixture lab and beta users reveal. Stories that do not finish return to the backlog; they are never marked "done except tests".

## 16.8 Risk Register

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R-1 | Parser cannot round-trip real configs | Medium | High | Corpus-first development; G3 release-blocking; R2 beta feeds failures back before any editing ships |
| R-2 | A change breaks a production website | Low | Very high | Full pipeline, auto-rollback, "previously healthy domains" check, edit beta limited to opt-in non-critical servers |
| R-3 | Other tools (certbot, panels, humans) edit config concurrently | Medium | Medium | Drift detection (FR-1102); read-only for panel environments; never use `certbot --nginx` |
| R-4 | Users uncomfortable granting privileges | Medium | Medium | Read-only mode is useful alone (R2); helper is readable and narrow; honest privilege statement |
| R-5 | SSH environments vary (bastions, non-standard ports, MFA) | Medium | Medium | Support standard SSH in MVP; log unsupported cases from beta for Phase 2 |
| R-6 | Let's Encrypt rate limits during development | Medium | Low | Staging environment only in tests (FR-904) |
| R-7 | Scope creep toward the long-term vision | High | High | Non-goals list (7.2); PO rejects stories outside Section 7 until MVP ships |
| R-8 | AI-generated code passes tests but hides subtle bugs in parser/pipeline | Medium | High | Human review mandatory for `nginx-parser`, `nginx-model`, `pipeline`, `helper`; property tests; one story per session (Section 17) |
| R-9 | Config on disk differs from running config (edited but never reloaded), so a VNM reload deploys someone else's edit | Medium | High | FR-410 detection, banner, acknowledgement in preview; listed files in preview |
| R-10 | An edit to a shared snippet changes several websites | Medium | High | Snippet directives read-only in Visual Mode (10.6.2); UI lists every block that uses the snippet |
| R-11 | Health checks cause false-positive rollbacks (non-loopback listens, `proxy_protocol`, access rules) | Medium | Medium | FR-1108 rules: any HTTP response counts; real listen address; baseline comparison; skipped checks reported; lab cases in US-506 |
| R-12 | Team capacity / bus factor: effectively one developer plus Claude, and the PO is also the Scrum Master | High | High | Capacity capped at 20 and re-forecast after S2; S13 buffer; ADRs and CLAUDE.md keep knowledge out of one head |

---

# 17. Building with Claude

The product is built with **Claude Code**. Claude writes most of the code, but it is not the Product Owner and not the final reviewer. These rules keep AI-assisted development aligned with the agile process and the safety guarantees above.

## 17.1 Working rules

1. **One story per session.** Start each Claude Code session with a single story ID. Don't mix stories.
2. **Plan before code.** Ask Claude for a plan (files to touch, tests to write, risks) and approve it before implementation.
3. **Tests first for critical packages.** For `nginx-parser`, `nginx-model`, `pipeline` and `helper`, write the failing tests from the acceptance criteria before the implementation.
4. **The fixture lab is the only server.** Claude must never be given real server credentials. Integration tests run against `fixtures/lab` only.
5. **Small diffs.** If a story's diff exceeds ~600 changed lines (excluding fixtures), split the story.
6. **Human review is mandatory** for the four critical packages above. Elsewhere, a second Claude review session plus a human skim is acceptable.
7. **Record decisions.** Any architectural choice made during a session goes into `docs/adr/NNNN-title.md`.
8. **Keep the PRD true.** If implementation reveals the PRD is wrong, update the PRD in the same PR and flag it at sprint review.

## 17.2 `CLAUDE.md` (repository root)

```markdown
# VNM — instructions for Claude

## What this is
Visual Nginx Manager: connect to existing Linux servers over SSH, discover and
visualize their existing Nginx configuration, and safely edit it.
Full requirements: docs/PRD.md. Requirement IDs (FR-, NFR-, US-, G1–G4) are authoritative.

## Non-negotiable rules
- Never modify configuration the model does not understand (G2). Patch the CST; never regenerate existing files.
- parse → serialize with no edits must be byte-identical (G3). Run `pnpm test:roundtrip` after any parser/model change.
- Parse and hash files from their on-disk bytes (helper `read-config`), never from `nginx -T` output (FR-402).
- Never edit directives that come from an included snippet or are inherited from an outer context (10.6.2).
- Never build shell commands by concatenating user input. Remote operations use the command allowlist in packages/ssh or vnm-helper subcommands.
- Never log, return or print credentials. Use the redacting logger.
- Never run `certbot --nginx`. Never reload Nginx if `nginx -t` failed.
- Tests only ever connect to fixtures/lab servers. Never ask for or use real server credentials.

## Architecture boundaries
- packages/nginx-parser: no dependencies.
- packages/nginx-model: depends only on nginx-parser and shared. No I/O.
- packages/pipeline: the only place that writes to servers.
- apps/web never receives credentials.

## Commands
- pnpm install | pnpm dev | pnpm test | pnpm test:roundtrip | pnpm test:integration | pnpm e2e
- pnpm lab:up | pnpm lab:reset | pnpm lab:down

## Workflow for each story
1. Read the story and its FR references in docs/PRD.md.
2. Propose a plan (files, tests, risks). Wait for approval.
3. Write failing tests from the acceptance criteria.
4. Implement until tests pass. Run lint, typecheck, unit, round-trip and (if relevant) integration tests.
5. Summarize: what changed, which AC each test covers, anything the PRD got wrong.

## Style
TypeScript strict mode. zod for all external input. Small pure functions in parser/model.
Commit messages start with the story ID, e.g. "US-303: add CST serializer".
```

## 17.3 Session prompt template

```text
We are working on story US-XXX from docs/PRD.md (Sprint N).
Read the story, its acceptance criteria and the referenced FR sections.
First give me a plan: files to create/change, tests mapped to each AC,
fixture-lab scenario used, and risks. Do not write code until I approve.
```

## 17.4 Review checklist (for human or second-Claude review)

- Does every acceptance criterion have a test that would fail without the change?
- Could this change alter bytes outside the intended span (G1) or touch unsupported nodes (G2)?
- Is any user input reaching a shell command without the allowlist/helper?
- Could any credential reach a log, error or API response?
- On failure at any step, is the server left in a verified-good state?
- Does the code respect the package dependency rules in 13.2?
- Is the PRD still accurate?

## 17.5 Suggested session order for Sprint 0

1. TS-01 — scaffold the monorepo and CI.
2. TS-04 — add `CLAUDE.md` (copy from 17.2) so later sessions inherit the rules.
3. TS-03 — build the fixture lab (Dockerfiles for sshd + Nginx, lab keys, backend apps).
4. TS-05 — seed the parser corpus.
5. TS-02 — VNM Compose stack and operator login.

---

# 18. Open Questions

| # | Question | Needed by |
|---|---|---|
| Q1 | Final product name and licence (open source vs proprietary) | R2 |
| Q2 | ~~Should R2 beta users be able to export an anonymized config for the corpus directly from the UI?~~ **Resolved v1.1: yes, US-407 (S6).** Export only, with review before saving; nothing is sent automatically. | — |
| Q3 | Support for RHEL-family distributions (Rocky, Alma) in MVP or Phase 2? | S10 |
| Q4 | Is a hosted SaaS edition planned later? If yes, which parts of Section 11 need redesign? | After R4 |
| Q5 | Should VNM offer to install certbot, or only show instructions? (MVP: instructions only) | S14 |
| Q6 | Does NFR-501's "< 10 minutes" include installing the helper and sudoers lines? If yes, is sudoers editing acceptable for the "non-DevOps" users in Section 1, or should Interactive sudo be the recommended default for them? | S4 (onboarding copy, US-406) |

---

# 19. Future Product Direction

Once the MVP is stable, expand in phases. Each phase gets its own PRD revision.

| Phase | Theme | Examples |
|---|---|---|
| 2 | Application management | PM2, systemd, Docker, Node.js/Python process control; headers, caching, rate limiting in Nginx; RBAC |
| 3 | Infrastructure management | Firewall, DNS, monitoring, scheduled health checks and alerting, backups, storage, networking |
| 4 | Intelligent infrastructure | Diagnosis, configuration and security recommendations, performance tuning, guided remediation |

Long-term positioning: **a visual operating layer for existing VPS infrastructure.**

---

# 20. Product Positioning

**One-line description**
> Connect any Linux server and manage its existing Nginx configuration visually — without manually editing configuration files.

**User-facing promise**
> Connect your server. See what's running. Manage Nginx safely.

**Long-term vision**
> Understand and control your existing infrastructure through a simple interface.

---

# 21. Glossary

| Term | Meaning |
|---|---|
| Access mode | The privilege level VNM has on a server: Read-only, Helper, Interactive sudo or Root (11.2) |
| CST | Concrete syntax tree: a parse tree that keeps every byte, whitespace and comment |
| Drift | Configuration changed on the server after VNM's last discovery |
| Effective configuration | The configuration Nginx actually loads, including all included files (`nginx -T`) |
| Fixture lab | Disposable Docker-based test servers with real SSH and Nginx (14.3) |
| Helper | `vnm-helper`, the optional root-owned script exposing a fixed set of operations (11.3) |
| Management level | Managed / Partially managed / Read-only classification of a server block (10.6.2) |
| Normalized model | VNM's structured view of websites, routes, SSL and redirects, built from the CST (10.5) |
| Snapshot | Immutable record of one discovery run |
| Walking skeleton | The thinnest end-to-end implementation of a feature, used to prove the architecture early (US-601) |
| Website | One or more server blocks sharing the same `server_name` set, presented as one object in the UI |

---

# Appendix A — Example End-to-End Journey (MVP)

A developer has an Ubuntu VPS with Nginx, a Node.js backend on :3000, a frontend and MongoDB. They want `api.myapp.com` to point to the backend.

| Step | User | System |
|---|---|---|
| 1 | Opens VNM, clicks **+ Connect server** | Shows the form |
| 2 | Enters host `203.x.x.x`, port 22, user `vnm`, SSH key | Validates the key format |
| 3 | Clicks **Test connection** | ✓ reachable ✓ authenticated; shows host key fingerprint |
| 4 | Confirms the fingerprint | Detects **Helper** access mode |
| 5 | — | Discovery: ✓ Ubuntu 24.04 ✓ Nginx 1.26 running ✓ Node.js on :3000 ✓ MongoDB ✓ 2 websites |
| 6 | Views dashboard and topology | `example.com → :3000`, `admin.example.com → :4000` |
| 7 | Clicks **+ Add website**; enters `api.myapp.com`, reverse proxy to `127.0.0.1:3000`, HTTPS on | Runs HTTPS pre-flight: ✓ DNS ✓ port 80 ✓ certbot |
| 8 | — | Preview: new file `sites-available/api.myapp.com.conf`, symlink, certificate to be issued |
| 9 | Clicks **Apply** | Compound change (FR-906). **Step 1:** HTTP site + ACME challenge location, through the full pipeline (lock → drift check → baseline → backup → write → verify intent → `nginx -t` ✓ → reload ✓ → health checks ✓). **Step 2:** certificate issued (webroot, deploy hook). **Step 3:** HTTPS patched in, through the full pipeline again. |
| 10 | Sees result | 🎉 `api.myapp.com` — HTTPS enabled, reverse proxy active, backend reachable, all 3 websites healthy |

The user never manually edited an Nginx configuration file.

# Appendix B — MVP Definition of Done (product level)

The MVP is complete when a user can take an **already-running VPS**, connect it without reinstalling or restructuring anything, and complete this workflow — with every success metric in Section 15 met:

```text
Existing VPS → Connect → Discover → See existing Nginx configuration
→ Understand domains → backends → Add/Edit reverse proxy → Configure HTTPS
→ Preview → Validate → Apply → Verify (→ Roll back if needed)
```
