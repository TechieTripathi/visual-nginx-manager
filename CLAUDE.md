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
packages/nginx   pure TS, no I/O: tokenize → parse → config (includes) → model → changes (plan) → diff
apps/api         Express 5 + Mongoose + ssh2: sessions, discovery, change planning, apply pipeline
apps/web         React 19 + Vite + Tailwind v4 + shadcn/ui + TanStack Query + React Router 7
```

**The core loop spans all three:**

1. **Discovery** (`apps/api/src/discovery.ts`, `services.ts#runDiscovery`) reads `nginx -T` only to learn *which* files are loaded, then reads each file's **on-disk bytes** (FR-402) and stores an immutable snapshot in MongoDB. Websites and routes are **never stored as records**: `analysisFromSnapshot` re-derives the model from snapshot files on every request.
2. **Planning** (`packages/nginx/src/changes.ts#planChange`) turns a `ChangeRequest` into file edits. `applyPlanInMemory` re-analyzes the result, and `checkIntent` diffs the before/after models and **refuses** the change if it touches anything beyond what was asked (G4). New change kinds need a branch in `checkIntent`.
3. **Preview**: `services.ts#createChange` stores a `Change` (diff, warnings, base hashes, optional `confirmText`) with status `previewed`. Nothing touches the server yet.
4. **Apply** (`apps/api/src/pipeline.ts#runChange`): lock → drift check against base hashes → health baseline → backup to `/var/lib/vnm/backups/<id>` → atomic write → verify on disk → `nginx -t` → reload (verified: same master, new workers) → health checks → rollback on failure. It runs server-side, independent of the browser. Progress streams over SSE (`/api/changes/:id/events`), and the UI falls back to polling. Restore creates a new change through the same pipeline.

**Editing model (G1/G3):** the tokenizer records each token's source span. Edits splice text into the original string (`applyEdits`). Files are never re-serialized from tokens, so bytes outside an edit are preserved by construction. Anything the model doesn't fully understand (shared snippets, `if`, regex/nested locations, upstreams, variable `proxy_pass`) is classified Partially managed or Read-only (`ManagementLevel`), shown, and never edited. Whole-file actions (enable, disable, delete website) are the exception (FR-805).

## Safety rules (non-negotiable, PRD 0.3)

- `packages/nginx` must stay pure: no `node:*`, fs, ssh or other `@vnm/*` imports (enforced by ESLint). Use its own `paths.ts`, not `node:path`.
- Remote commands: programs must be in the allowlist in `apps/api/src/ssh/remote.ts`. Shell scripts live only in `ssh/scripts.ts` as fixed text. Variable data goes in as positional args quoted with `shq`. File contents go over stdin. Never concatenate user input into a command.
- Values written into Nginx config must pass `packages/nginx/src/validate.ts`.
- Never reload when `nginx -t` fails. Never run `certbot --nginx`: only `certbot --version` or `certbot certonly --webroot`.
- Credentials are encrypted at rest (`crypto.ts`, master key file outside MongoDB), never returned by the API, and never logged. Log through `log.ts`, which redacts registered secrets. The sudo password lives in memory only (`ssh/sessions.ts`).
- The API has no login. `app.ts` checks the Host header, and state-changing requests need the `x-vnm-request: 1` header (the web `api.ts` client sends it). Keep both when adding routes.
- Use a non-production VM for manual testing. Never use or ask for real production credentials.

## Web app conventions (`apps/web/src`)

- UI primitives are shadcn/ui in `components/ui/` (generated; extending variants there is fine: Button has `busy` and `ghost-destructive`, Badge/Alert have `success|warning|danger|info|muted` tones). App-level wrappers are in `components/app.tsx`: `Panel`, `Notice`, `Modal`, `PageHeader`, `EmptyState`, `Field`, `ServerAvatar`, label maps. Don't recreate these per page. Theme tokens and fonts (Inter, JetBrains Mono via @fontsource) are in `index.css`; prefer tokens (`text-muted-foreground`, `bg-card`, `border`) over raw slate classes.
- Import alias `@/` → `src/` (tsconfig `paths` + Vite `resolve.alias`). shadcn config is in `apps/web/components.json`.
- Routing: `/servers/:id` renders `pages/ServerLayout.tsx`, which loads server + snapshot, owns the discovery mutation, and passes them to sub-pages through `useServer()` (outlet context). Sub-routes: index (Overview), `websites`, `websites/:wid`, `files`, `files/view?path=`, `history`, `connection`. Legacy `?tab=` and `/file?path=` links redirect.
- Sidebar (`components/AppShell.tsx`): server switcher dropdown plus the current server's sections only. **Websites are never listed in the sidebar.** Switching servers keeps the section but never a detail page.
- "Which server/website am I changing": `components/WorkTarget.tsx` context (server from `ServerLayout`, website added by `WebsitePage`). `ChangeFlow` shows it as "Applies to …" and names the apply button after it. Every change UI must go through `ActionButton`/`ChangeFlow` so it gets the preview, the target block and the typed confirmation (`confirmText`).
- Status is never shown by colour alone (NFR-503): badges and alerts always carry text.
- There are no web unit tests. Verify UI changes in a browser: run Vite and mock `/api/**` (e.g. Playwright route interception with a model built from `packages/nginx/test/helpers.ts#labAnalysis`) rather than pointing at a real server.

## Tests

- `packages/nginx/test/fixtures/` is a sample `/etc/nginx`. `labFiles()` / `labAnalysis()` in `test/helpers.ts` build discovery-shaped input from it: sites in `ENABLED` get a `sites-enabled/` symlink entry.
- `apps/api/test` covers remote command building (a fake `RawExec`), DNS and certificate checks. fast-check is available for property tests.
