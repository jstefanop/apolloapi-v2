#!/bin/bash
# load_settings from miner_start.sh, run for real in a scratch directory.
#
# What this guards: 2.1.2 kept the power mode in a file of its own, and a unit
# updated from it must keep mining in that mode before anything is saved again.
#
# Run: bash tests/miner_settings.test.sh   (bash 3.2 and 5)

set -u
SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/backend/apollo-miner/miner_start.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

pass=0; fail=0
check() {
    if [ "$2" = "$3" ]; then pass=$((pass + 1)); printf '  ok   %s\n' "$1"
    else fail=$((fail + 1)); printf '  FAIL %s — expected [%s], got [%s]\n' "$1" "$2" "$3"; fi
}

cd "$tmp" || exit 1
eval "$(sed -n '/^load_settings()/,/^}/p' "$SCRIPT")"

load_settings
check "no files: no arguments" "" "$settings"

printf 'turbo' > mode
load_settings
check "mode without a miner_config: no arguments" "" "$settings"

printf -- '-host h -port 1 -user u' > miner_config
load_settings
check "2.1.2 config: mode file is used" "-host h -port 1 -user u -powermode turbo" "$settings"

printf -- '-host h -port 1 -user u -powermode eco' > miner_config
load_settings
check "newer config: its own mode wins" "-host h -port 1 -user u -powermode eco" "$settings"

rm mode
printf -- '-host h -port 1 -user u' > miner_config
load_settings
check "no mode file: config unchanged" "-host h -port 1 -user u" "$settings"

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
