#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/calver.sh
source "$script_dir/calver.sh"

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

tag=$(jq -er '.["."]' .release-please-manifest.json)
previous=$(git show HEAD^:.release-please-manifest.json | jq -er '.["."]')
calver_validate "$tag" || fail "Invalid CalVer $tag."
[[ "$tag" != "$previous" ]] || fail "Expected a new CalVer."
if calver_validate "$previous"; then
  calver_gt "$tag" "$previous" || fail "Expected CalVer $tag to be newer than $previous."
fi

commit=$(git rev-parse HEAD)
assets=(.artifacts/release/*/sets/*.txt .artifacts/release/*/dist-bundle.tar.gz)
default_list=(.artifacts/release/*/sets/all-defaults.txt)
[[ "${#default_list[@]}" == 1 && -f "${default_list[0]}" ]] || fail "Expected one staged all-defaults.txt."

notes=$(mktemp)
trap 'rm -f "$notes"' EXIT
awk -v tag="$tag" '
  $1 == "##" {
    if (found) exit
    if ($2 != tag && index($2, "[" tag "](") != 1) exit
    found = 1
    next
  }
  found { print }
' CHANGELOG.md > "$notes"
[[ -s "$notes" ]] || fail "Missing changelog entry for $tag."

find_release() {
  gh api --paginate "repos/$GITHUB_REPOSITORY/releases" |
    jq -cs --arg tag "$tag" '[.[][] | select(.tag_name == $tag)] |
      if length > 1 then error("Multiple releases for " + $tag) else .[0] end'
}

check_tag() {
  # Prefer the peeled commit if the remote tag is annotated.
  local target
  target=$(git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}" |
    awk '$2 ~ /\^\{\}$/ {peeled = $1; next} {plain = $1} END {print (peeled ? peeled : plain)}')
  [[ "$target" == "$commit" || ( "$1" == draft && -z "$target" ) ]] ||
    fail "Remote tag $tag does not point to $commit."
}

asset_matches() {
  local checksum
  checksum=$(sha256sum "$1") || return 1
  jq -e --arg name "${1##*/}" --arg digest "sha256:${checksum%% *}" \
    '.assets | any(.name == $name and .state == "uploaded" and .digest == $digest)' \
    <<< "$release" >/dev/null
}

release=$(find_release)
if [[ "$(jq -r '.draft' <<< "$release")" != false ]]; then
  check_tag draft
  if [[ "$release" == null ]]; then
    release=$(gh api --method POST "repos/$GITHUB_REPOSITORY/releases" \
      -f tag_name="$tag" -f target_commitish="$commit" -f name="$tag" -F body=@"$notes" -F draft=true)
  fi
  [[ "$(jq -r '.draft' <<< "$release")" == true &&
     "$(jq -r '.target_commitish' <<< "$release")" == "$commit" ]] ||
    fail "Draft $tag belongs to another release."

  for asset in "${assets[@]}"; do
    if ! asset_matches "$asset"; then
      gh release upload "$tag" "$asset" --clobber
    fi
  done
  release_id=$(jq -er '.id' <<< "$release")
  release=$(gh api "repos/$GITHUB_REPOSITORY/releases/$release_id")
fi

[[ "$(jq '.assets | length' <<< "$release")" == "${#assets[@]}" ]] ||
  fail "Unexpected number of assets for $tag."
for asset in "${assets[@]}"; do
  asset_matches "$asset" || fail "Asset $asset does not match the staged file."
done

published=false
if [[ "$(jq -r '.draft' <<< "$release")" == true ]]; then
  gh api --method PATCH "repos/$GITHUB_REPOSITORY/releases/$release_id" \
    -F draft=false -f make_latest=true --jq .html_url
  published=true
fi
check_tag published

base="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases"
verify_subscription() {
  local checksum
  checksum=$(curl --fail --silent --show-error --location --retry 5 --retry-all-errors "$1" | sha256sum)
  [[ "${checksum%% *}" == "$expected" ]] || fail "Subscription bytes do not match at $1."
}

expected=$(sha256sum "${default_list[0]}")
expected=${expected%% *}
verify_subscription "$base/download/$tag/all-defaults.txt"
latest=$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)
if [[ "$published" == true || "$latest" == "$tag" ]]; then
  verify_subscription "$base/latest/download/all-defaults.txt"
fi

# Let Release Please plan the next release after the current release passes verification.
pending=$(gh pr view "$PR_NUMBER" --json labels --jq '.labels | any(.name == "autorelease: pending")')
if [[ "$pending" == true ]]; then
  gh pr edit "$PR_NUMBER" --remove-label 'autorelease: pending'
fi
