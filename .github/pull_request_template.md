## What and why

<!-- What does this change, and why? Link the issue: Closes #… -->

Requirement IDs: <!-- e.g. FR-402 -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Config sample or tests
- [ ] Documentation
- [ ] UI or accessibility
- [ ] Platform support
- [ ] Safety or security
- [ ] Dependencies, build or refactoring

## How it was tested

<!-- Tests added, and what you tried by hand (OS and Nginx version of the test VM). -->

## Checklist

Skip the lines that don't apply.

- [ ] `npm run lint`, `npm run typecheck` and `npm test` pass
- [ ] Config changes go through an intent and `planChange` (no pipeline bypass)
- [ ] Remote commands follow the allowlist and `shq` rules (`apps/api/src/ssh/remote.ts`)
- [ ] Tests added or updated (parser corpus case, fakehost pipeline test, …)
- [ ] UI changes: checked in a browser, screenshots attached, status not shown by colour alone
- [ ] No real hostnames, IP addresses or credentials in code, fixtures or screenshots
- [ ] `docs/PRD.md` updated if behaviour differs from it
