#!/usr/bin/env bash

# Shared daily UTC CalVer helpers for YEAR.DATE.SEQUENCE versions.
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

calver_validate() {
  local version=${1:-}
  [[ "$version" =~ ^[0-9]{4}\.[1-9][0-9]{2,3}\.[1-9][0-9]*$ ]] || return 1

  local year rest date_part month day padded checked
  year=${version%%.*}
  rest=${version#*.}
  date_part=${rest%%.*}
  month=$(( 10#$date_part / 100 ))
  day=$(( 10#$date_part % 100 ))
  (( month >= 1 && month <= 12 && day >= 1 && day <= 31 )) || return 1

  printf -v padded '%04d-%02d-%02d' "$(( 10#$year ))" "$month" "$day"
  checked=$(date -u -d "$padded" '+%Y-%m-%d' 2>/dev/null) || return 1
  [[ "$checked" == "$padded" ]]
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

calver_gt() {
  local a=${1:-}
  local b=${2:-}
  calver_validate "$a" || return 1
  calver_validate "$b" || return 1

  local a_year a_rest a_date a_seq
  local b_year b_rest b_date b_seq
  a_year=${a%%.*}; a_rest=${a#*.}; a_date=${a_rest%%.*}; a_seq=${a_rest#*.}
  b_year=${b%%.*}; b_rest=${b#*.}; b_date=${b_rest%%.*}; b_seq=${b_rest#*.}

  if (( 10#$a_year != 10#$b_year )); then
    (( 10#$a_year > 10#$b_year ))
    return
  fi
  if (( 10#$a_date != 10#$b_date )); then
    (( 10#$a_date > 10#$b_date ))
    return
  fi
  (( 10#$a_seq > 10#$b_seq ))
}
