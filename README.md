# Visual Nginx Manager (VNM)

[![CI](https://github.com/TechieTripathi/visual-nginx-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/TechieTripathi/visual-nginx-manager/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Connect to an existing Linux server over SSH, see what its Nginx is really doing, and change it safely
without hand-editing config files.

Most Nginx tools generate new configuration or take over the server. VNM works with the configuration you
already have: it reads your files, edits only the lines it needs to, and leaves every other byte alone.
No agent runs on the server; only Let's Encrypt needs `certbot` there.

> **Status: early (0.1).** Try it on a non-production server first.

![The Websites page: every site on the server with its type, target, HTTPS status and whether VNM can edit it](docs/screenshots/websites.png)

## Features

- **See everything:** websites, domains, routes, proxy targets, redirects, certificates and disabled sites, each linked to its file and line.
- **Edit websites:** add a reverse-proxy site, change a proxy target, remove a route, or enable, disable and delete a site.
- **HTTPS:** Let's Encrypt, your own certificate (PEM or `.pfx`), or one already on the server. Replace, renew, and see what expires soon.
- **Logs:** search, filter, download and live tail.
- **Safe changes:** every change shows a diff first, then is backed up, checked with `nginx -t`, reloaded and health-checked. If a step fails, VNM restores the previous files.
- **Undo:** restore any applied change from the history page.
- **Teams:** accounts, roles, per-server access and an audit log.

If Nginx is managed by Docker or a hosting panel (cPanel, Plesk, …), VNM shows everything but doesn't change it.

## Screenshots

| 1. Review the change | 2. Apply it, step by step |
|---|---|
| ![Preview of a proxy target change, with its risk, the affected website and the diff](docs/screenshots/change-preview.png) | ![The applied change: backup, write, nginx -t, reload and health checks all passed](docs/screenshots/change-applied.png) |

**Certificates:** what each site uses, when it expires and how it renews.

![The Certificates page, with one certificate that expires in 11 days](docs/screenshots/certificates.png)

<sub>Taken on a simulated server with example data.</sub>

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer, and MongoDB on `127.0.0.1:27017`.

```sh
git clone https://github.com/TechieTripathi/visual-nginx-manager.git
cd visual-nginx-manager
npm ci
npm start
```

Open **http://127.0.0.1:5170** and sign up. **The first account becomes the administrator.** Then click
**Connect server**.

No MongoDB? If you have Docker, this starts one and keeps its data in a volume:

```sh
docker run -d --name vnm-mongo --ulimit nofile=64000:64000 -p 127.0.0.1:27017:27017 -v vnm-mongo:/data/db mongo:8
```

Two things to know before you use it for real:

- **Back up `~/.config/vnm/master.key`.** It encrypts the saved server credentials, and they can't be recovered without it.
- **Keep VNM on `127.0.0.1`, or put HTTPS in front of it.** Otherwise passwords and session cookies travel in clear text.

### Supported servers

| | Supported |
|---|---|
| OS | Ubuntu 20.04 or newer, Debian 11 or newer, with systemd |
| Nginx | 1.18 or newer, from the distribution or nginx.org |
| Access | SSH with a key or password. Changes need root or sudo; without it, VNM is view-only. |

## Documentation

- [User guide](docs/user-guide.md): connecting, making changes, HTTPS, settings and troubleshooting
- [Contributing](CONTRIBUTING.md): set-up, safety rules and which pull requests are welcome
- [Contribution ideas](docs/contribution-ideas.md): things to build, from small to large
- [Product requirements](docs/PRD.md): the full plan (Section 0 is what's built today)
- [Security policy](SECURITY.md): how to report a vulnerability

## Development

```sh
npm run dev          # API on :5170, web UI on http://127.0.0.1:5173, with hot reload
npm test             # tests that need MongoDB are skipped when it isn't running
npm run lint
npm run typecheck
npm run build
```

```
packages/nginx/   Pure TypeScript engine: parser, website model, change planner. No I/O.
apps/api/         Express + MongoDB + ssh2: discovery, certificates, accounts, apply pipeline
apps/web/         React + Vite + Tailwind UI
```

## Contributing

Contributions are welcome, including bug reports and sample configurations. Start with
[CONTRIBUTING.md](CONTRIBUTING.md), and please follow the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). VNM is an independent project. It is not affiliated with or endorsed by F5 or NGINX;
NGINX is a trademark of F5, Inc.
