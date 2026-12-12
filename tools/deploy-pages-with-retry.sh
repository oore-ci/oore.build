#!/usr/bin/env bash
# Run a Cloudflare Pages deploy Make target with backoff on transient 5xx errors.
# Kept self-contained because release.yml sparse-checks it out under trusted/.
#
# Usage: deploy-pages-with-retry.sh <make-target>
set -euo pipefail

if [[ "$#" -ne 1 ]]; then
  echo "Usage: $0 <make-target>" >&2
  exit 2
fi

target="$1"
log_file="$(mktemp)"
trap 'rm -f "$log_file"' EXIT

for attempt in 1 2 3 4; do
  if make "$target" 2>&1 | tee "$log_file"; then
    exit 0
  fi

  if ! grep -Eq '(HTTP status|status code:)[[:space:]]*5[0-9]{2}' "$log_file"; then
    echo "${target} failed with a non-transient error; not retrying." >&2
    exit 1
  fi

  if [[ "$attempt" -eq 4 ]]; then
    echo "${target} still failed after ${attempt} attempts." >&2
    exit 1
  fi

  delay=$((attempt * 15))
  echo "${target} hit a transient Cloudflare API error; retrying in ${delay}s (${attempt}/4)."
  sleep "$delay"
done
