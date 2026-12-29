#!/bin/sh
set -eu

lock_hash="$(sha256sum package-lock.json | cut -d ' ' -f 1)"
installed_hash_file="node_modules/.tousapp-package-lock"

if [ ! -f "$installed_hash_file" ] || [ "$(cat "$installed_hash_file")" != "$lock_hash" ]; then
  npm ci
  printf '%s' "$lock_hash" > "$installed_hash_file"
fi

exec npx expo start --host lan
