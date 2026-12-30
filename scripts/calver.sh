#!/usr/bin/env bash

# Daily UTC CalVer helpers for YEAR.DATE.SEQUENCE versions.
# DATE is UTC month * 100 + day with no leading zero.
# SEQUENCE starts at 1 per UTC day.

calver_year_date() {
  local date_spec=${1:-now}
  local year month day
  year=$(date -u -d "$date_spec" '+%Y')
  month=$(date -u -d "$date_spec" '+%-m')
  day=$(date -u -d "$date_spec" '+%-d')
  printf '%s.%d\n' "$year" "$(( 10#$month * 100 + 10#$day ))"
}

calver_next() {
  local year_date=${1:?Missing YEAR.DATE prefix}
  shift
  local max_seq=0
  local v seq
  for v in "$@"; do
    [[ -n "$v" ]] || continue
    if [[ "$v" == "$year_date".* ]]; then
      seq=${v#"$year_date".}
      if [[ "$seq" =~ ^[1-9][0-9]*$ ]] && (( 10#$seq > max_seq )); then
        max_seq=$(( 10#$seq ))
      fi
    fi
  done
  printf '%s.%d\n' "$year_date" "$(( max_seq + 1 ))"
}
