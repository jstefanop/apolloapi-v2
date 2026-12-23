#!/bin/bash
# backend/utils/image_install, run for real with its system paths moved into a
# scratch root and the system commands stubbed.
#
# What this guards: a build or copy that fails stops the install. Carrying on
# ended in "Installation complete" on an image with no web page or no miner.
#
# Run: bash tests/image_install.test.sh   (bash 3.2 and 5)

set -u
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp:?}"' EXIT

pass=0; fail=0
check() {
    if [ "$2" = "$3" ]; then pass=$((pass + 1)); printf '  ok   %s\n' "$1"
    else fail=$((fail + 1)); printf '  FAIL %s — expected [%s], got [%s]\n' "$1" "$2" "$3"; fi
}

root="$tmp/root"
export ROOT="$root" REPO

script="$tmp/image_install"
sed -e "s#/opt/apolloapi#$root/opt/apolloapi#g" \
    -e "s#/usr/local/nvm#$root/usr/local/nvm#g" \
    -e "s#/home/futurebit#$root/home/futurebit#g" \
    -e "s#/etc/#$root/etc/#g" \
    -e 's#"\$EUID" -ne 0#0 -ne 0#' \
    "$REPO/backend/utils/image_install" > "$script"

# Never run a copy that could still reach a real system path.
if sed "s#$root##g; s/^[[:space:]]*#.*//" "$script" | diff - <(sed 's/^[[:space:]]*#.*//' "$REPO/backend/utils/image_install") \
    | grep '^<' | grep -vq 'EUID\|0 -ne 0'; then
    echo "the scratch copy differs in more than its paths"; exit 1
fi
if grep -v '^[[:space:]]*#' "$script" | sed "s#$root/[^ ]*##g" | grep -qE '(^|[^a-z.])/(opt|etc|usr|home)/'; then
    echo "a system path was left in the scratch copy"; exit 1
fi

bin="$tmp/bin"; mkdir -p "$bin"
for c in apt-get adduser usermod chown systemctl curl npm; do
    printf '#!/bin/bash\n[ "${BREAK:-}" = "%s" ] && exit 1\nexit 0\n' "$c" > "$bin/$c"
done
printf '#!/bin/bash\necho "  Candidate: 1.0"\n' > "$bin/apt-cache"
printf '#!/bin/bash\necho aarch64\n' > "$bin/uname"
# yarn, "yarn build" and the folder it runs in name the step to break.
cat > "$bin/yarn" <<'STUB'
#!/bin/bash
step="yarn-$(basename "$PWD")${1:+-$1}"
[ "${BREAK:-}" = "$step" ] && exit 1
exit 0
STUB
cat > "$bin/git" <<'STUB'
#!/bin/bash
dest="${!#}"
mkdir -p "$dest"
case "$dest" in *apolloui-v2) exit 0 ;; esac
cd "$REPO" || exit 1
mkdir -p "$dest/docs" "$dest/backend/node/bin/core-31.3/aarch64" \
    "$dest/backend/apollo-miner/bin/aarch64" "$dest/backend/ckpool/bin/aarch64" "$dest/backend/utils"
cp -R backend/systemd backend/default-configs backend/rc.local backend/torrc "$dest/backend/"
printf 'exit 0\n' | tee "$dest/backend/firewall" > "$dest/backend/utils/install-journald.sh"
touch "$dest/docs/FutureBit-Apollo-II-Guide.pdf" "$dest/backend/node/bin/core-31.3/aarch64/bitcoind" \
    "$dest/backend/ckpool/bin/aarch64/ckpool"
for b in apollo-miner apollo-miner-v2 apollo-miner-v3 apollo-helper; do
    touch "$dest/backend/apollo-miner/bin/aarch64/$b"
done
[ -n "${MISSING:-}" ] && rm "$dest/$MISSING"
exit 0
STUB
chmod +x "$bin"/*

run() {
    rm -rf "${root:?}"
    mkdir -p "$root/etc/systemd/system" "$root/etc/tor" "$root/home/futurebit/Desktop" "$root/usr/local/nvm"
    touch "$root/etc/sudoers"
    printf 'nvm() { [ "${BREAK:-}" != "nvm-$1" ]; }\n' > "$root/usr/local/nvm/nvm.sh"
    out="$(PATH="$bin:$PATH" bash "$script" dev test 2>&1)"; rc=$?
    done_line="$(grep -c 'Installation complete' <<<"$out")"
}

run
check "nothing broken: exits 0" "0" "$rc"
check "nothing broken: complete" "1" "$done_line"
check "nothing broken: no copy failed" "" "$(grep '^cp:' <<<"$out")"

for step in nvm-install npm yarn-apolloapi yarn-apolloui-v2 yarn-apolloui-v2-build; do
    export BREAK="$step"; run; unset BREAK
    check "$step fails: stops" "1 0" "$rc $done_line"
done

for file in \
    backend/apollo-miner/bin/aarch64/apollo-miner \
    backend/apollo-miner/bin/aarch64/apollo-miner-v2 \
    backend/apollo-miner/bin/aarch64/apollo-miner-v3 \
    backend/apollo-miner/bin/aarch64/apollo-helper \
    backend/node/bin/core-31.3/aarch64/bitcoind \
    backend/ckpool/bin/aarch64/ckpool \
    backend/systemd/apollo-ui-v2.service \
    backend/rc.local
do
    export MISSING="$file"; run; unset MISSING
    check "${file##*/} missing: stops" "1 0" "$rc $done_line"
done

# The slow-network install before it is only a first try.
export BREAK="yarn-apolloui-v2-install"; run; unset BREAK
check "first UI install fails, second works: complete" "0 1" "$rc $done_line"

export BREAK="adduser"; run; unset BREAK
check "user already there: complete" "0 1" "$rc $done_line"

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
