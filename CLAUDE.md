# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Visual Nginx Manager (VNM), Lean MVP: connect to an existing Linux server over SSH, discover its real Nginx configuration, and change it safely (preview → backup → write → `nginx -t` → reload → verify → rollback). Requirements live in `docs/PRD.md`; **Section 0 is the MVP actually being built** (React/Vite + Express + MongoDB, npm workspaces, no Docker). Later sections describe the long-term plan (pnpm, Fastify, SQLite, fixture lab, helper script); don't implement those unless asked. Requirement IDs (`FR-…`, `NFR-…`, `US-…`, G1–G4) are stable: reference them in code comments, tests and commits, and update the PRD in the same change if implementation proves it wrong.

## Commands

Node ≥ 22. `npm run dev` needs MongoDB (default `127.0.0.1:27017`). Settings are `VNM_*` env vars read in `apps/api/src/config.ts`. `npm run dev` loads the repo-root `.env` and `npm start` loads `.env.prod` (both gitignored; template in `.env.example`) with Node's `--env-file-if-exists`, so no dotenv package is needed.

```sh
npm run dev          # builds packages/nginx, then API (:5170, tsx watch) + web (:5173, Vite; proxies /api)
npm test             # vitest: packages/*/test and apps/api/test (no web tests)
npx vitest run packages/nginx/test/parse.test.ts      # one file
npx vitest run -t "partial name of a test"            # one test by name
npm run lint         # eslint (flat config at repo root)
npm run typecheck    # builds packages/nginx first, then tsc --noEmit in every workspace
npm run build        # nginx → api → web
npm start            # production: the API serves apps/web/dist on :5170
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck, test and `npm audit --audit-level=critical`.

`apps/api` and `apps/web` import `@vnm/nginx` through its **built `dist/`** (package `exports`). After changing `packages/nginx/src`, rebuild it (`npm run build -w @vnm/nginx`) or the API/web see stale code. Vitest imports sources directly, so tests don't need the build.

## Architecture

```
packages/nginx   pure TS, no I/O: tokenize → parse → config (includes) → scope/model → plan (intent registry) → facts/impact/risk
apps/api         Express 5 + Mongoose + ssh2: sessions, discovery, change planning, apply pipeline
apps/web         React 19 + Vite + Tailwind v4 + shadcn/ui + TanStack Query + React Router 7
```

**The core loop spans all three:**

1. **Discovery** (`apps/api/src/discovery.ts`, `services.ts#runDiscovery`) reads `nginx -T` only to learn *which* files are loaded, then reads each file's **on-disk bytes** (FR-402) and stores an immutable snapshot in MongoDB. Websites and routes are **never stored as records**: `analysisFromSnapshot` re-derives the model from snapshot files on every request.
2. **Planning** (`packages/nginx/src/plan.ts#planChange`) is the single entry point. Every kind of change is an **intent** in the registry (`registerIntent`): a planner (usually built with `EditSet` from `edits.ts`), a base risk, an optional kind-specific `check`, and an `allowed` blast-radius guard (scope keys the change may touch). `planChange` applies the plan in memory (`applyPlanInMemory`), refuses new parse errors, computes the website-level `semanticDiff` **and** the generic directive-level `factsDiff`, runs the checks, then attaches `impact` (`impact.ts`: affected sites, shared pools/zones, global) and `risk` (`risk.ts`). High risk ⇒ typed confirmation. **New features add an intent; they never bypass this.**
   Engine helpers: `scope.ts` (context tree), `directives.ts` (inheritance/default table), `effective.ts#resolveEffective` (effective value + source + override), `locations.ts` (location-precedence simulator), `generate.ts` (site/pool/stream templates).
3. **Preview**: `services.ts#createChange` stores a `Change` (diff, warnings, base hashes, `expectedFacts`, `impact`, `risk`, optional `confirmText`) with status `previewed`. Nothing touches the server yet.
4. **Apply** (`apps/api/src/pipeline.ts#runChange`): lock → drift check against base hashes → health baseline → backup to `/var/lib/vnm/backups/<id>` → atomic write → verify on disk (bytes, website diff **and** generic facts diff) → `nginx -t` → reload (verified: same master, new workers) → health checks → rollback on failure. It runs server-side, independent of the browser. Progress streams over SSE (`/api/changes/:id/events`), and the UI falls back to polling. Restore creates a new change through the same pipeline.

**Editing model (G1/G3):** the tokenizer records each token's source span. Edits splice text into the original string (`applyEdits`). Files are never re-serialized from tokens, so bytes outside an edit are preserved by construction. Anything the model doesn't fully understand (shared snippets, `if`, regex/nested locations, upstreams, variable `proxy_pass`) is classified Partially managed or Read-only (`ManagementLevel`), shown, and never edited. Whole-file actions (enable, disable, delete website) are the exception (FR-805).

## Safety rules (non-negotiable, PRD 0.3)

- `packages/nginx` must stay pure: no `node:*`, fs, ssh or other `@vnm/*` imports (enforced by ESLint). Use its own `paths.ts`, not `node:path`.
- Remote commands: programs must be in the allowlist in `apps/api/src/ssh/remote.ts`. Shell scripts live only in `ssh/scripts.ts` as fixed text. Variable data goes in as positional args quoted with `shq`. File contents go over stdin. Never concatenate user input into a command.
- Values written into Nginx config must pass `packages/nginx/src/validate.ts`.
- Never reload when `nginx -t` fails. Never run `certbot --nginx`: only `certbot --version` or `certbot certonly --webroot`.
- Credentials are encrypted at rest (`crypto.ts`, master key file outside MongoDB), never returned by the API, and never logged. Log through `log.ts`, which redacts registered secrets. The sudo password lives in memory only (`ssh/sessions.ts`).
- FR-404: `environment.ts#classifyEnvironment` decides whether VNM may modify a server; `services.ts#assertModifiable` enforces it for every change (and `/changes/:id/apply` re-checks). New write paths must call it.
- Logs and certificates are read-only views (`observe.ts`). Log reads only accept paths from the snapshot's `logs` list; certificate discovery reads only `ssl_certificate` files and drops any content containing a private key. Live tail uses `Remote.stream` (stdin kept open; the script stops on EOF).
- HTTPS lives in `packages/nginx/src/https.ts`: `enable-https-config` (every HTTP block of the site, any TCP port), `add-acme-location` (port-80 blocks only) and `replace-certificate` (only `ssl_certificate(_key)` args change, via `EditSet.setDirective`). `services.createHttpsChange` picks enable vs replace from `website.https`. Certificate sources: Let's Encrypt, PEM, `.pfx` (`apps/api/src/pfx.ts`, node-forge, converted in memory), or `existing` (a snapshot certificate; the key path comes only from the config via `keyForCertificate`, never from the request). `certs.ts#certificateSource` classes each certificate (letsencrypt / vnm / server / external) when certificates are read (`observe.ts#certificatesView`); replacing an external one needs `acknowledgeExternal`. `services.ts#websiteHttps` (GET `/servers/:id/websites/:wid/https`) is the read-only HTTPS analysis behind the web `ManageCertificate` dialog; it dry-runs the planners to say which options work. Certificate phases carry `servedCertificate {fingerprint, domains}`: after reload the pipeline runs the `servedCert` script (`openssl s_client` with SNI) and rolls back on a mismatch. Upload errors throw `CertificateRejected` (message + `details`, returned as `details` in the 422 body). Let's Encrypt: `services.ts#letsEncryptPrechecks` (certbot, port 80, duplicate port-80 blocks, DNS, `reach.ts` from the VNM host) runs before any planning; `createRenewChange` = challenge location → `certonly --webroot --force-renewal` → `reloadOnly` phase with `servedCertificate.fingerprint = 'issued'` (read by `issueCertificate`). `pipeline.ts#explainCertbot` turns certbot output into advice. Uploaded keys live (encrypted) in the Change only until written: `pipeline.ts#purgeSecrets` runs when a change finishes and on cancel, and `expireStalePreviews` (startup + every 15 min) cancels unapplied key-bearing previews after an hour. Upload folder: `certs.ts#storageRoot` (server convention) unless `VNM_SSL_DIR`. Alert thresholds: `config.alertDays` (`VNM_CERT_ALERT_DAYS`). The test fakehost has fake `ss` (Nginx on 80/443), a fake `certbot` that issues a real self-signed certificate, and a fake `openssl` whose `s_client` presents the configured certificate (or `state/served-cert`).
- Accounts (`auth.ts`): scrypt passwords, a random session token in an HttpOnly SameSite=Strict cookie (only its SHA-256 stored in `Session`), idle + absolute expiry, login throttling, open signup (first account = admin). `app.ts` also checks the Host header and requires `x-vnm-request: 1` on state-changing requests (CSRF); keep both.
- Authorization (`access.ts`): `ROLES` → `PERMISSIONS` (add a role there); `UserServer` assigns servers (`servers.all` = every server). **Every server-scoped route must resolve its server with `routes.ts#loadServer(req)` (→ `serverForUser`) and every change with `loadChange(req)`**: an unassigned server answers 404 like a missing one. Applying needs `permissionFor(change)` (risk, or the Nginx action). Admin API: `admin.ts`. Audit: `audit.ts#audit(...)` for security-relevant actions (never secrets). HTTP tests log in with `test/session.ts#loginAs`.
- Use a non-production VM for manual testing. Never use or ask for real production credentials.

## Web app conventions (`apps/web/src`)

- UI primitives are shadcn/ui in `components/ui/` (generated; extending variants there is fine: Button has `busy` and `ghost-destructive`, Badge/Alert have `success|warning|danger|info|muted` tones). App-level wrappers are in `components/app.tsx`: `Panel`, `Notice`, `Modal`, `PageHeader`, `EmptyState`, `Field`, `ServerAvatar`, label maps. Don't recreate these per page. Theme tokens and fonts (Inter, JetBrains Mono via @fontsource) are in `index.css`; prefer tokens (`text-muted-foreground`, `bg-card`, `border`) over raw slate classes.
- Import alias `@/` → `src/` (tsconfig `paths` + Vite `resolve.alias`). shadcn config is in `apps/web/components.json`.
- Routing: `/servers/:id` renders `pages/ServerLayout.tsx`, which loads server + snapshot, owns the discovery mutation, and passes them to sub-pages through `useServer()` (outlet context). Sub-routes: index (Overview), `websites`, `websites/:wid`, `certificates`, `logs`, `files`, `files/view?path=`, `history`, `connection`. Public routes `/login`, `/signup`; everything else is behind `auth.tsx#RequireAuth`, admin pages (`pages/admin/`) behind `RequirePermission`. `useAuth().can(permission)` decides what to show; the API decides what is allowed. Legacy `?tab=` and `/file?path=` links redirect.
- Sidebar (`components/AppShell.tsx`): server switcher dropdown plus the current server's sections only. **Websites are never listed in the sidebar.** Switching servers keeps the section but never a detail page.
- "Which server/website am I changing": `components/WorkTarget.tsx` context (server from `ServerLayout`, website added by `WebsitePage`). `ChangeFlow` shows it as "Applies to …" and names the apply button after it. Every change UI must go through `ActionButton`/`ChangeFlow` so it gets the preview, the target block and the typed confirmation (`confirmText`).
- Status is never shown by colour alone (NFR-503): badges and alerts always carry text.
- There are no web unit tests. Verify UI changes in a browser: run Vite and mock `/api/**` (e.g. Playwright route interception with a model built from `packages/nginx/test/helpers.ts#labAnalysis`) rather than pointing at a real server.

## Tests

- `packages/nginx/test/fixtures/` is a sample `/etc/nginx`. `labFiles()` / `labAnalysis()` in `test/helpers.ts` build discovery-shaped input from it: sites in `ENABLED` get a `sites-enabled/` symlink entry.
- `packages/nginx/test/corpus/<case>/` holds 30+ realistic config trees (`root/` mirrors `/`, `case.json` has the main path, symlinks and expectations). `corpus.test.ts` checks parsing, token spans, expectations, engine invariants, that every planner either plans safely or refuses with `ChangeRefused`, and the ≥80% Managed/Partial metric. Add a case whenever a real server shows a new layout.
- `apps/api/test/fakehost/` is a **test-only** simulated server (fake `nginx`, `systemctl`, `ps`, `curl`, `certbot`, `mkdir` on PATH, a temp `/etc/nginx`). `fakehost.ts#isolate` hides the machine's real Nginx, Docker and panel paths from VNM's scripts; extend it when a script reads a new fixed path. Tests swap SSH for it with `vi.mock('../src/ssh/sessions.js', …sessionsMock)`; the app has no hook for it. `pipeline.test.ts` runs the real pipeline end to end (needs local MongoDB; skipped otherwise).
- `apps/api/test` also covers remote command building (a fake `RawExec`), DNS and certificate checks. fast-check is available for property tests.
