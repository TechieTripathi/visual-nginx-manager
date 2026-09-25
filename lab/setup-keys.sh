#!/bin/sh
# Generates the lab SSH key once. The key only ever unlocks the local lab container.
set -eu
cd "$(dirname "$0")/keys"
if [ ! -f lab_ed25519 ]; then
  ssh-keygen -q -t ed25519 -N '' -C vnm-lab -f lab_ed25519
  echo "Generated lab/keys/lab_ed25519"
fi
