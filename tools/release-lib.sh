#!/usr/bin/env bash
# Shared helpers for release, versioning, and signing scripts under tools/.
# Not sourced by scripts that are sparse-checked out standalone (e.g. require-current-release.sh).

# Print [workspace.package].version from a Cargo.toml path (default: Cargo.toml)
# or from stdin when passed "-".
workspace_version() {
  local source="${1:-Cargo.toml}"
  if [[ "$source" == "-" ]]; then set --; else set -- "$source"; fi
  awk '
    $0 == "[workspace.package]" { inside = 1; next }
    inside && /^\[/ { exit }
    inside && /^[[:space:]]*version[[:space:]]*=/ {
      value = $0
      sub(/^[^=]*=[[:space:]]*"/, "", value)
      sub(/"[[:space:]]*$/, "", value)
      print value
      exit
    }
  ' "$@"
}

# Return 0 when semver $1 > $2 (X.Y.Z), else 1.
semver_gt() {
  local a b c x y z
  IFS=. read -r a b c <<<"${1:-0.0.0}"
  IFS=. read -r x y z <<<"${2:-0.0.0}"
  a="${a:-0}"; b="${b:-0}"; c="${c:-0}"
  x="${x:-0}"; y="${y:-0}"; z="${z:-0}"
  if (( a != x )); then (( a > x )); return; fi
  if (( b != y )); then (( b > y )); return; fi
  (( c > z ))
}

# Print the newest stable version (X.Y.Z, without leading "v") or 0.0.0 if none.
latest_stable_version() {
  local tag
  tag="$(git tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | grep -Ev -- '-' | head -n1 || true)"
  if [[ -z "$tag" ]]; then
    printf '0.0.0\n'
  else
    printf '%s\n' "${tag#v}"
  fi
}

# Print the next prerelease tag v<version>-<channel>.<N> after existing git tags.
next_prerelease_tag() {
  local version="$1" channel="$2" previous number
  previous="$(git tag -l "v$version-$channel.*" --sort=-v:refname | head -n1 || true)"
  number="${previous##*.}"
  [[ "$number" =~ ^[0-9]+$ ]] || number=0
  printf 'v%s-%s.%s\n' "$version" "$channel" "$((number + 1))"
}

# Validate that $1 contains exactly one valid ssh-ed25519 public key (ignoring
# blank and comment lines) and print "<type> <base64>".
normalize_ed25519_key() {
  local file="$1" key=""
  key="$(awk '
    /^[[:space:]]*($|#)/ { next }
    NF >= 2 && $1 == "ssh-ed25519" {
      count += 1
      key = $1 " " $2
      next
    }
    { invalid = 1 }
    END {
      if (invalid || count != 1) exit 1
      print key
    }
  ' "$file")" || return 1
  ssh-keygen -l -f - <<<"$key" >/dev/null 2>&1 || return 1
  printf '%s\n' "$key"
}
