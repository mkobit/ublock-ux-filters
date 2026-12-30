#!/usr/bin/env bash
# Publishes the staged lists as the next CalVer release, if they differ from the latest release.
# Usage: publish-release.sh <staged directory from `bun run stage:release`>
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/calver.sh
source "$script_dir/calver.sh"

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

staged=${1:?Missing staged directory}
bundle="$staged/dist-bundle.tar.gz"
default_list="$staged/bundles/all-defaults.txt"
[[ -f "$bundle" && -f "$default_list" ]] || fail "Missing staged release files in $staged."
assets=("$staged"/bundles/*.txt "$bundle")

commit=$(git rev-parse HEAD)
tip=$(git ls-remote origin refs/heads/main | cut -f1)
if [[ "$commit" != "$tip" ]]; then
  # The run for the newer commit publishes these changes too.
  printf 'Skipped: %s is not the latest commit on main.\n' "$commit"
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

releases=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases" | jq -cs 'add // []')
release=$(jq -c --arg commit "$commit" \
  '[.[] | select(.target_commitish == $commit)] | sort_by(.draft) | .[0]' <<< "$releases")
if [[ "$(jq -r '.draft' <<< "$release")" == false ]]; then
  printf 'Skipped: %s already has release %s.\n' "$commit" "$(jq -r '.tag_name' <<< "$release")"
  exit 0
fi

# Unpacks the lists without the version header, which changes with each commit.
unpack_lists() {
  mkdir -p "$2"
  tar -xzf "$1" -C "$2"
  find "$2" -name '*.txt' -exec sed -i '/^! Version: /d' {} +
  rm -f "$2/manifest.json"
}

previous=$(jq -r '[.[] | select(.draft == false)] | max_by(.published_at) | .tag_name // empty' <<< "$releases")
unpack_lists "$bundle" "$work/new"
if [[ -n "$previous" ]]; then
  gh release download "$previous" --repo "$GITHUB_REPOSITORY" --pattern dist-bundle.tar.gz --dir "$work/download"
  unpack_lists "$work/download/dist-bundle.tar.gz" "$work/old"
  if diff -rq "$work/old" "$work/new"; then
    printf 'Skipped: the lists are the same as in release %s.\n' "$previous"
    exit 0
  fi
fi

if [[ "$release" == null ]]; then
  tags=$(git ls-remote --tags --refs origin | sed 's|.*refs/tags/||')
  mapfile -t existing < <(printf '%s\n' "$tags"; jq -r '.[].tag_name' <<< "$releases")
  tag=$(calver_next "$(calver_year_date "@$(git show -s --format=%ct HEAD)")" "${existing[@]}")

  {
    printf 'uBlock Origin filter lists, built from %s.\n\n' "$commit"
    if [[ -n "$previous" ]]; then
      git log --format='- %s' "$previous..$commit" -- filters bundles packages/builder packages/schema
    else
      printf -- '- First automatic release.\n'
    fi
    printf '\nThese files do not change. To get updates, subscribe to the live lists in the README.\n'
  } > "$work/notes.md"

  release=$(gh api --method POST "repos/$GITHUB_REPOSITORY/releases" \
    -f tag_name="$tag" -f target_commitish="$commit" -f name="$tag" -F body=@"$work/notes.md" -F draft=true)
fi

tag=$(jq -er '.tag_name' <<< "$release")
release_id=$(jq -er '.id' <<< "$release")

asset_matches() {
  local checksum
  checksum=$(sha256sum "$1") || return 1
  jq -e --arg name "${1##*/}" --arg digest "sha256:${checksum%% *}" \
    '.assets | any(.name == $name and .state == "uploaded" and .digest == $digest)' \
    <<< "$release" >/dev/null
}

for asset in "${assets[@]}"; do
  if ! asset_matches "$asset"; then
    gh release upload "$tag" "$asset" --clobber --repo "$GITHUB_REPOSITORY"
  fi
done

# An immutable release cannot be corrected, so check all files before publication.
release=$(gh api "repos/$GITHUB_REPOSITORY/releases/$release_id")
[[ "$(jq '.assets | length' <<< "$release")" == "${#assets[@]}" ]] ||
  fail "Unexpected number of assets for $tag."
for asset in "${assets[@]}"; do
  asset_matches "$asset" || fail "Asset $asset does not match the staged file."
done

gh api --method PATCH "repos/$GITHUB_REPOSITORY/releases/$release_id" \
  -F draft=false -f make_latest=true --jq .html_url

target=$(git ls-remote origin "refs/tags/$tag" | cut -f1)
[[ "$target" == "$commit" ]] || fail "Remote tag $tag does not point to $commit."
