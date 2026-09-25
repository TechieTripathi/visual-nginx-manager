#!/bin/sh
set -eu

# Tiny backend apps so proxy health checks are real.
python3 /opt/backend.py 3000 &
python3 /opt/backend.py 4000 &

# No systemd in the container: nginx runs as a normal daemon and is reloaded with `nginx -s reload`.
nginx

exec /usr/sbin/sshd -D -e
