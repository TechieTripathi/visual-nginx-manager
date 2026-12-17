# Contribution ideas

Things that would make VNM better and aren't built yet. Nobody is assigned to them: to take one, open an
issue saying so (or comment on the existing one), so two people don't build the same thing.

Read [CONTRIBUTING.md](../CONTRIBUTING.md) first. IDs such as `FR-802` refer to the [PRD](PRD.md).

## Good first contributions

No deep knowledge of the code needed.

| Idea | Where to start |
|---|---|
| Add an anonymised config layout to the test corpus | `packages/nginx/test/corpus/`: copy a case folder and edit its `case.json` |
| Add a short demo GIF to the README | Use a test server with `example.com` names; current screenshots are in `docs/screenshots/` |
| Write a guide for running VNM as a service, behind an HTTPS reverse proxy | `docs/`; settings are in the [user guide](user-guide.md#8-settings-environment-variables) |
| Load pages on demand: the web bundle is over 600 kB | `apps/web/src/main.tsx` |
| Add a dark theme switch | Colours are tokens in `apps/web/src/index.css` |
| Add a health endpoint for uptime monitoring | `apps/api/src/app.ts` |
| Export the audit log as CSV | `apps/api/src/admin.ts`, `apps/web/src/pages/admin/` |

## Medium: finish what the engine can already do

The engine has tested code for these, but nothing in the app uses it yet. Each needs an intent in
`packages/nginx/src/plan.ts`, then the API and a form in the web UI.

| Idea | Existing code |
|---|---|
| Add a static website (FR-802) | `generate.ts#staticSite` |
| Add a redirect website (FR-802) | `generate.ts#redirectSite` |
| Add a PHP website | `generate.ts#phpSite` |
| Add a route to an existing website, and warn when another route would win (FR-803) | `locations.ts#analyzeRoute` |
| "Which route handles this URL?" tool (read-only, so no intent needed) | `locations.ts#matchLocation` |
| Show where a setting's value comes from (read-only) | `effective.ts#resolveEffective`, `explain` |

Also medium-sized, starting from scratch:

- Turn the HTTP → HTTPS redirect on or off without changing the certificate (FR-803)
- Turn WebSocket support on or off for a route
- Detect the apps behind each port: Node.js, PM2, Docker, systemd (FR-301, display only)
- Browser tests for the web UI, with `/api/**` mocked
- Reset a forgotten password

## Large: agree on the design first

Open an issue with your proposed approach before writing code.

| Idea | Why it needs a discussion |
|---|---|
| Load balancing: create and edit upstreams | Upstreams are shared, so one edit can affect several sites. `generate.ts#upstreamLines` exists. |
| TCP/UDP proxying (`stream`) | Needs checks for port conflicts. `generate.ts#streamServerLines` exists. |
| Headers, caching and rate limiting | Nginx's inheritance rules make small edits surprising |
| Raw file editor (Advanced Mode, FR-1002) | Must use the same preview and rollback pipeline |
| Wildcard certificates (DNS challenge) | Needs DNS provider credentials; a non-goal in the current PRD (7.2) |
| Expiry alerts by email or webhook | Needs scheduled checks while nobody is logged in |
| Two-factor login or single sign-on | Security-sensitive |
| Docker image and Compose file for VNM | Where the master key is stored and backed up |
| RHEL, Rocky, AlmaLinux and Fedora support | SELinux and different paths; needs testing on real systems |
| Least-privilege helper script instead of full sudo (PRD 11.3) | Changes the security model |
| Connect through a jump host | Host keys must be verified for both hops |
| Site map: domains → routes → backends | Must stay readable on servers with many sites |
