#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/calver.sh
source "$script_dir/calver.sh"

version=$(git log -1 --format=%B | git interpret-trailers --parse --only-trailers |
  awk 'tolower($1) == "release-as:" { sub(/^[^:]*:[[:space:]]*/, ""); sub(/[[:space:]]+$/, ""); print }' |
  tail -n 1)

if [[ -n "$version" ]]; then
  commit_ts=$(git show -s --format=%ct HEAD)
  year_date=$(calver_year_date "@$commit_ts")

  existing=()
  while IFS= read -r line; do
    [[ -n "$line" ]] && existing+=("$line")
  done < <(
    {
      git ls-remote --tags origin |
        awk '{
          ref = $2
          sub(/^refs\/tags\//, "", ref)
          sub(/\^\{\}$/, "", ref)
          if (ref != "") print ref
        }'
      gh api --paginate "repos/$GITHUB_REPOSITORY/releases" |
        jq -r '.[].tag_name // empty'
      if [[ -f .release-please-manifest.json ]]; then
        jq -r '.["."] // empty' .release-please-manifest.json
      fi
    } | sort -u
  )

  expected=$(calver_next "$year_date" ${existing[@]+"${existing[@]}"})
  if [[ "$version" != "$expected" ]]; then
    printf 'Set Release-As to the next UTC CalVer %s.\n' "$expected" >&2
    exit 1
  fi
else
  open_pr=$(gh pr list --base main --head release-please--branches--main --json number --jq '.[0].number // empty')
  if [[ -z "$open_pr" ]]; then
    exit 0
  fi
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  printf 'plan=true\n' >> "$GITHUB_OUTPUT"
fi
