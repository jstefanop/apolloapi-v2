#!/bin/bash
# backend/utils/detect_board.sh, run for real against a scratch root, with stub
# i2cget, hostnamectl, systemctl and sleep that log how they were called.
#
# What this guards: only an Apollo 3 image with a working bus and no DCDC answer
# becomes a Solo Node, and that unit gets the new board name, hostname, hosts
# entry and guide before it reboots.
#
# Run: bash tests/detect_board.test.sh   (bash 3.2 and 5)

set -u
SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/backend/utils/detect_board.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

pass=0; fail=0
check() {
    if [ "$2" = "$3" ]; then pass=$((pass + 1)); printf '  ok   %s\n' "$1"
    else fail=$((fail + 1)); printf '  FAIL %s — expected [%s], got [%s]\n' "$1" "$2" "$3"; fi
}

# i2cget answers for an address listed in I2C_ANSWERS, or for every call from
# number I2C_ANSWER_FROM on.
mkdir -p "$tmp/bin" "$tmp/i2c"
cat > "$tmp/i2c/i2cget" <<'STUB'
#!/bin/bash
echo "i2cget $*" >> "$LOG"
n=$(grep -c '^i2cget' "$LOG")
case " ${I2C_ANSWERS:-} " in *" $3 "*) echo 0x22; exit 0 ;; esac
if [ -n "${I2C_ANSWER_FROM:-}" ] && [ "$n" -ge "$I2C_ANSWER_FROM" ]; then echo 0x22; exit 0; fi
echo "Error: Read failed" >&2
exit 2
STUB
for cmd in hostnamectl systemctl sleep; do
    printf '#!/bin/bash\necho "%s $*" >> "$LOG"\n' "$cmd" > "$tmp/bin/$cmd"
done
chmod +x "$tmp/bin/"* "$tmp/i2c/i2cget"

root="$tmp/root"
LOG="$tmp/log"
export LOG

hosts_before="$(printf '127.0.0.1\tlocalhost\n127.0.1.1\tfuturebit-apollo-3\n::1\tlocalhost ip6-localhost')"

# A fresh Apollo III image: $1 board name, $2 "bus" when /dev/i2c-3 exists.
make_root() {
    rm -rf "$root"
    mkdir -p "$root/etc" "$root/dev" "$root/home/futurebit/Desktop" "$root/opt/apolloapi/docs"
    printf 'BOARD=rock-5b-plus\nBOARD_NAME="%s"\nVENDOR="FutureBit Apollo OS"\n' "$1" > "$root/etc/armbian-release"
    cp "$root/etc/armbian-release" "$root/etc/armbian-image-release"
    printf '%s\n' "$hosts_before" > "$root/etc/hosts"
    touch "$root/home/futurebit/Desktop/FutureBit-Apollo-III-Guide.pdf" \
          "$root/opt/apolloapi/docs/FutureBit-Solo-Node-Guide.pdf"
    if [ "$2" = bus ]; then touch "$root/dev/i2c-3"; fi
    : > "$LOG"
}

run() {
    PATH="${RUN_PATH:-$tmp/bin:$tmp/i2c:$PATH}" DETECT_BOARD_ROOT="$root" bash "$SCRIPT" >/dev/null 2>&1
}

board() { sed -n 's/^BOARD_NAME=//p' "$root/etc/$1"; }
calls() { grep -c "^$1" "$LOG"; }
unchanged() {
    check "$1: board name kept"      '"Apollo 3"' "$(board armbian-release)"
    check "$1: hosts kept"           "$hosts_before" "$(cat "$root/etc/hosts")"
    check "$1: no hostname change"   "0" "$(calls hostnamectl)"
    check "$1: no reboot"            "0" "$(calls systemctl)"
    check "$1: Apollo III guide kept" "yes" "$([ -f "$root/home/futurebit/Desktop/FutureBit-Apollo-III-Guide.pdf" ] && echo yes)"
}

make_root "Apollo 3" bus
I2C_ANSWERS="0x11 0x14" run; rc=$?
check "hashboard: exits 0" "0" "$rc"
unchanged "hashboard"
check "hashboard: one probe" "1" "$(calls i2cget)"

make_root "Apollo 3" bus
I2C_ANSWERS="0x14" run
unchanged "only 0x14 answers"

make_root "Apollo 3" bus
I2C_ANSWER_FROM=5 run
unchanged "answers on the third try"
check "answers on the third try: slept twice" "2" "$(calls sleep)"

make_root "Apollo 3" nobus
run
unchanged "no i2c-3"
check "no i2c-3: no probe" "0" "$(calls i2cget)"

make_root "Apollo 3" bus
RUN_PATH="$tmp/bin:/usr/bin:/bin" run
unchanged "no i2cget"

make_root "Apollo 3 Standard" bus
run
check "Standard: board name kept" '"Apollo 3 Standard"' "$(board armbian-release)"
check "Standard: no probe" "0" "$(calls i2cget)"

make_root "Solo Node" bus
run
check "Solo Node: no probe" "0" "$(calls i2cget)"
check "Solo Node: no reboot" "0" "$(calls systemctl)"

make_root "Apollo 3" bus
run; rc=$?
check "no hashboard: exits 0" "0" "$rc"
check "no hashboard: three tries of both addresses" "6" "$(calls i2cget)"
check "no hashboard: release renamed" '"Solo Node"' "$(board armbian-release)"
check "no hashboard: image-release renamed" '"Solo Node"' "$(board armbian-image-release)"
check "no hashboard: other release lines kept" "BOARD=rock-5b-plus" "$(sed -n 1p "$root/etc/armbian-release")"
check "no hashboard: hosts entry renamed" \
    "$(printf '127.0.0.1\tlocalhost\n127.0.1.1\tfuturebit-solo-node\n::1\tlocalhost ip6-localhost')" \
    "$(cat "$root/etc/hosts")"
check "no hashboard: hostname set" "hostnamectl set-hostname futurebit-solo-node" "$(grep '^hostnamectl' "$LOG")"
check "no hashboard: Apollo III guide removed" "no" "$([ -e "$root/home/futurebit/Desktop/FutureBit-Apollo-III-Guide.pdf" ] && echo yes || echo no)"
check "no hashboard: Solo Node guide copied" "yes" "$([ -f "$root/home/futurebit/Desktop/FutureBit-Solo-Node-Guide.pdf" ] && echo yes)"
check "no hashboard: reboots last" "systemctl reboot" "$(tail -n 1 "$LOG")"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
