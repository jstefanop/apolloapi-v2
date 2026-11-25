#!/bin/bash
# backend/utils/nmcli_secret, run for real with a stub nmcli that prints the
# argv it was given, one [arg] per line.
#
# What this guards: the Wi-Fi key reaches nmcli intact, in place of the
# placeholder, while the command line sudo logs holds only the placeholder.
#
# Run: bash tests/nmcli_secret.test.sh   (bash 3.2 and 5)

set -u
HELPER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/backend/utils/nmcli_secret"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

pass=0; fail=0
check() {
    if [ "$2" = "$3" ]; then pass=$((pass + 1)); printf '  ok   %s\n' "$1"
    else fail=$((fail + 1)); printf '  FAIL %s — expected [%s], got [%s]\n' "$1" "$2" "$3"; fi
}

mkdir -p "$tmp/bin"
cat > "$tmp/bin/nmcli" <<'STUB'
#!/bin/bash
for a in "$@"; do printf '[%s]\n' "$a"; done
exit "${NMCLI_EXIT:-0}"
STUB
chmod +x "$tmp/bin/nmcli"
export PATH="$tmp/bin:$PATH"

P='@@placeholder@@'
key="p'a\$\$ \`word\` \"x\" ; rm -rf /"

out="$(printf '%s' "$key" | bash "$HELPER" "$P" dev wifi connect 'My Net' password "$P" hidden yes)"; rc=$?
check "exits with nmcli's status"           "0" "$rc"
check "key replaces the placeholder intact" "[$key]" "$(sed -n 6p <<<"$out")"
check "other args pass through unchanged"   "[My Net]" "$(sed -n 4p <<<"$out")"
check "argument count unchanged"            "8" "$(wc -l <<<"$out" | tr -d ' ')"
check "placeholder does not reach nmcli"    "0" "$(grep -c -F "[$P]" <<<"$out")"

out="$(printf '%s' "$key" | bash "$HELPER" "$P" c add wifi-sec.psk "$P")"
check "works for c add too"                 "[$key]" "$(sed -n 4p <<<"$out")"

out="$(printf '' | bash "$HELPER" "$P" dev status)"
check "no placeholder: args as given"       "[dev]
[status]" "$out"

printf '%s' "$key" | NMCLI_EXIT=10 bash "$HELPER" "$P" dev wifi connect x password "$P" >/dev/null; rc=$?
check "nmcli's failure is passed back"      "10" "$rc"

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
