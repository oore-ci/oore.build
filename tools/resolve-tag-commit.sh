#!/usr/bin/env bash
# Resolve a GitHub release tag to its immutable commit SHA via the GitHub API.
# Kept self-contained because release.yml sparse-checks it out under trusted/.
#
# Usage: resolve-tag-commit.sh <tag> [expected-commit]
#   Without expected-commit: prints the resolved 40-char commit SHA.
#   With expected-commit:    exits non-zero if the tag moved off expected-commit.
set -euo pipefail

if [[ "$#" -lt 1 || "$#" -gt 2 ]]; then
  echo "Usage: $0 <tag> [expected-commit]" >&2
  exit 2
fi

tag="$1"
expected_commit="${2:-}"

ref_info="$(
  gh api \
    "repos/$GITHUB_REPOSITORY/git/ref/tags/$tag" \
    --jq '[.object.type, .object.sha] | @tsv'
)" || {
  echo 'The release tag does not resolve to a commit.' >&2
  exit 1
}
IFS=$'\t' read -r object_type object_sha <<< "$ref_info"

for _ in 1 2 3 4 5; do
  case "$object_type" in
    commit)
      [[ "$object_sha" =~ ^[0-9a-f]{40}$ ]] || {
        echo 'The release tag did not resolve to a valid commit.' >&2
        exit 1
      }
      if [[ -n "$expected_commit" ]]; then
        [[ "$object_sha" == "$expected_commit" ]] || {
          echo 'The release tag moved after source resolution.' >&2
          exit 1
        }
      else
        printf '%s\n' "$object_sha"
      fi
      exit 0
      ;;
    tag)
      ref_info="$(
        gh api \
          "repos/$GITHUB_REPOSITORY/git/tags/$object_sha" \
          --jq '[.object.type, .object.sha] | @tsv'
      )" || {
        echo 'The release tag does not resolve to a commit.' >&2
        exit 1
      }
      IFS=$'\t' read -r object_type object_sha <<< "$ref_info"
      ;;
    *)
      echo 'The release tag does not point to a commit.' >&2
      exit 1
      ;;
  esac
done

echo 'The release tag has too many nested tag objects.' >&2
exit 1
