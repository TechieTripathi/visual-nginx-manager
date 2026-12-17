# Security policy

VNM holds SSH credentials and runs privileged commands on servers, so we take security reports seriously.

## Reporting a vulnerability

**Please don't open a public issue.** Report it privately through GitHub instead:
**Security → Report a vulnerability** on this repository.

Include what you can:

- the affected version or commit
- steps to reproduce, or a proof of concept against a test VM
- the impact (for example credential exposure, command injection, or config written without validation)

We aim to reply within 7 days, and we'll keep you updated until a fix is released. With your
permission, we'll credit you in the release notes.

## Scope

The following are in scope:

- command injection or unsafe remote command construction
- credential or private-key leaks (API responses, logs, MongoDB, backups)
- bypasses of the apply pipeline (writing without preview, reloading after a failed `nginx -t`,
  skipping rollback)
- login, session or role bypasses, and access to a server the user isn't assigned to
- bypasses of the Host-header check or the `x-vnm-request` check
- writing unvalidated values into Nginx config

The following are **known limitations** and aren't vulnerabilities:

- VNM doesn't provide HTTPS itself. It listens on `127.0.0.1` by default (`VNM_HOST`); exposing it
  without an HTTPS reverse proxy in front is unsupported.
- Anyone who can reach VNM can sign up. New accounts get no servers until an administrator grants access.
- Anyone who can read the master key file and the MongoDB database can decrypt stored credentials.

## Supported versions

Only the latest `main` gets security fixes during the MVP.
