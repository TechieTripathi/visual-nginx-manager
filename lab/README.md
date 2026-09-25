# Lab test server (optional, needs Docker)

Not used yet — the MVP is tested against your own non-production VM and an in-memory fake server.
When Docker is available (`sudo usermod -aG docker $USER`, then log in again):

```sh
sh lab/setup-keys.sh
docker compose -f lab/docker-compose.yml up -d --build --wait
```

SSH: `localhost:2222`, users `root`/`deploy` (key `lab/keys/lab_ed25519`), `sudoer` / `sudoer-pass`, `viewer` / `viewer-pass`.
HTTP: `localhost:8080` with `Host: api.lab.test` etc.
