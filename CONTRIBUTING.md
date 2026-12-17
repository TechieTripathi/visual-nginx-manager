# Contributing to Visual Nginx Manager

Thanks for helping. VNM edits live Nginx servers over SSH, so safety matters more than speed here.
Please read this page before you open a pull request.

## Before you start

- **Open an issue first** for anything bigger than a small fix, so we can agree on the approach.
- **Scope:** `docs/PRD.md` Section 0 is the MVP being built (React/Vite + Express + MongoDB, npm workspaces).
  Later sections are the long-term plan. Please don't implement them unless an issue asks for it.
- **Requirement IDs** (`FR-…`, `NFR-…`, `US-…`, G1–G4) are stable. Mention them in code comments, tests and
  commit messages. If your change shows the PRD is wrong, update the PRD in the same pull request.

## What you can contribute

Looking for something to build? See [docs/contribution-ideas.md](docs/contribution-ideas.md).

| Type | Examples | Issue first? |
|---|---|---|
| **Bug fix** | wrong parsing, a misleading error, a broken screen | Only if the fix is large |
| **Config sample** | an anonymised real-world layout for the test corpus | No |
| **Tests** | missing cases, web tests | No |
| **Documentation** | guides, corrections, screenshots | No |
| **UI and accessibility** | keyboard use, contrast, small screens, clearer wording | Only for a redesign |
| **New feature** | a new kind of change, a new page | Yes |
| **Platform support** | another Linux distribution or Nginx build | Yes |
| **Safety or security** | anything in the apply pipeline, SSH, accounts or encryption | Yes; report vulnerabilities [privately](SECURITY.md) |
| **Dependencies** | upgrades that fix a problem | Only for major versions or new packages |

These are unlikely to be merged:

- anything that skips the preview, backup or rollback steps
- editing configuration owned by Docker or a hosting panel
- features outside the product's scope: app deployment, or managing containers, databases, firewalls or DNS records (PRD 7.2)
- large reformatting or refactoring without an agreed issue

## Set up

You need Node ≥ 22 and a local MongoDB (default `127.0.0.1:27017`).

```sh
npm ci
cp .env.example .env # optional: the defaults work with a local MongoDB
npm run dev          # API on :5170, web on :5173
```

Test against a **throwaway VM**, never a production server. Don't share real credentials, hostnames
or IP addresses in issues, tests or fixtures. Use `example.com`/`example.net` and `192.0.2.0/24`,
`198.51.100.0/24` or `203.0.113.0/24`.

## Checks

CI runs these, and all of them must pass:

```sh
npm run lint
npm run typecheck
npm test             # 54 API tests need local MongoDB; they are skipped without it
npm audit --audit-level=critical
```

CI runs MongoDB, so start it locally too before changing `apps/api` (the [README](README.md#quick-start) has a
Docker command).

Outside the tests, `apps/api` and `apps/web` import `@vnm/nginx` from its built `dist/`. After changing
`packages/nginx/src`, run `npm run build -w @vnm/nginx`.

## How the code is laid out

```
packages/nginx   pure TypeScript, no I/O: parse → model → plan → impact/risk
apps/api         Express 5 + Mongoose + ssh2: sessions, discovery, planning, apply pipeline
apps/web         React 19 + Vite + Tailwind v4 + shadcn/ui
```

`CLAUDE.md` has a detailed architecture tour. It was written for AI assistants, but it also works
well as a guide for people.

## Safety rules

Pull requests that break these rules won't be merged.

- `packages/nginx` stays pure: no `node:*`, fs, ssh or other `@vnm/*` imports (ESLint enforces this).
- Every config change is an **intent** registered with `registerIntent` and planned through `planChange`.
  Don't write around the preview → backup → write → `nginx -t` → reload → verify → rollback pipeline.
- Edits splice text into the original file. Never re-serialize a file from tokens.
- Remote programs must be in the allowlist in `apps/api/src/ssh/remote.ts`. Shell scripts live only in
  `ssh/scripts.ts`. Variable data goes in as positional arguments quoted with `shq`. Never concatenate
  user input into a command.
- Values written into Nginx config must pass `packages/nginx/src/validate.ts`.
- Never reload when `nginx -t` fails. Never run `certbot --nginx`.
- Credentials are encrypted at rest, never returned by the API and never logged. Log through `log.ts`.
- New write paths must call `services.ts#assertModifiable`.
- Every route for a server or a change must load it with `loadServer(req)` or `loadChange(req)`, which check
  that the user has access.
- New routes keep the Host-header check and the `x-vnm-request: 1` requirement.
- The UI never shows status by colour alone (NFR-503).

## Tests

- Parser or engine changes: add or extend tests in `packages/nginx/test`. If a real server uses a layout
  the parser doesn't handle yet, add an anonymised case under `packages/nginx/test/corpus/`.
- API changes: `apps/api/test` has a simulated server (`test/fakehost/`) for end-to-end pipeline tests.
- There are no web unit tests. For UI changes, run Vite with `/api/**` mocked, check it in a browser,
  and add screenshots to the pull request.

## Pull requests

- Fork the repository, branch from `main`, and open the pull request against `main`.
- Keep each pull request to one topic, and explain *why* as well as *what*.
- Write commit messages in the imperative mood ("Add …", "Fix …") and include the requirement IDs.
- By contributing, you agree that your work is licensed under the project's [MIT License](LICENSE).

## Security issues

Don't open a public issue. See [SECURITY.md](SECURITY.md).
