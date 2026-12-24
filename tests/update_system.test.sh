#!/bin/bash
# backend/update and backend/update_system, run for real with their system paths
# moved into a scratch root and the system commands stubbed.
#
# What this guards: a package install or UI build that fails stops the update,
# with the old page and the old code still in place and no reboot. Carrying on
# replaced the binaries and rebooted into a device with no web page.
#
# Run: bash tests/update_system.test.sh   (bash 3.2 and 5)

set -u
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp:?}"' EXIT
cd "$tmp" || exit 1

pass=0; fail=0
check() {
    if [ "$2" = "$3" ]; then pass=$((pass + 1)); printf '  ok   %s\n' "$1"
    else fail=$((fail + 1)); printf '  FAIL %s — expected [%s], got [%s]\n' "$1" "$2" "$3"; fi
}

root="$tmp/root"
api="$root/opt/apolloapi"
ui="$api/apolloui-v2"
marker="$root/tmp/update_progress"
export LOG="$tmp/calls"

localize() {
    sed -e "s#/opt/apolloapi#$api#g" \
        -e "s#/usr/local/nvm#$root/usr/local/nvm#g" \
        -e "s#/etc/systemd#$root/etc/systemd#g" \
        -e "s#/tmp/update_progress#$marker#g" \
        -e 's#"\$EUID" -ne 0#0 -ne 0#' "$1" > "$2"
    # Never run a copy that could still reach a real system path.
    if grep -v '^[[:space:]]*#' "$2" | sed "s#$root/[^ ]*##g" | grep -qE '(^|[^a-z.])/(opt|etc|usr|home|tmp)/'; then
        echo "a system path was left in the scratch copy of $1"; exit 1
    fi
}
localize "$REPO/backend/update_system" "$tmp/update_system"
localize "$REPO/backend/update" "$tmp/update"

bin="$tmp/bin"; mkdir -p "$bin"
for c in systemctl chown sleep reboot install; do
    printf '#!/bin/bash\necho "%s $*" >> "$LOG"\n' "$c" > "$bin/$c"
done
printf '#!/bin/bash\ncase "$*" in *max_connections*) echo 64 ;; esac\n' > "$bin/sqlite3"
# The command and the folder it runs in name the step to break.
cat > "$bin/npm" <<'STUB'
#!/bin/bash
[ "$1" = install ] || exit 0
echo "npm-install" >> "$LOG"
[ -f package.json ] && [ -f package-lock.json ] && [ -f .npmrc ] || exit 1
# Like npm: what it replaces is gone before a download can fail.
rm -rf node_modules/next; mkdir -p node_modules/next
echo new > node_modules/.package-lock.json
[ "${BREAK:-}" = npm-install ] && exit 1
echo new > node_modules/next/version
exit 0
STUB
cat > "$bin/yarn" <<'STUB'
#!/bin/bash
step="yarn-$(basename "$PWD")${1:+-$1}"
echo "$step" >> "$LOG"
if [ "$1" = build ]; then
    out="${NEXT_DIST_DIR:-.next}"
    [ -n "${OLD_UI:-}" ] && out=.next
    mkdir -p "$out/cache"
    echo "old page during build: $(cat .next/page 2>/dev/null)" >> "$LOG"
    [ "${BREAK:-}" = "$step" ] && exit 1
    echo new > "$out/page"
fi
[ "${BREAK:-}" = "$step" ] && exit 1
exit 0
STUB
# The updater's git helper, recording a rollback.
cat > "$tmp/update_git.sh" <<'STUB'
apollo_git_current_branch() { echo main; }
apollo_git_current_commit() { echo abc; }
apollo_git_fetch_main() { :; }
apollo_git_checkout_main() { :; }
apollo_git_matches_main() { :; }
apollo_git_restore() { echo "restore $(basename "$1")" >> "$LOG"; }
STUB
printf '#!/bin/bash\nexit 0\n' > "$bin/git"
chmod +x "$bin"/*

run() {
    rm -rf "${root:?}"
    mkdir -p "$root/usr/local/nvm" "$root/etc/systemd/system" "$root/tmp" "$ui/.next/cache" \
        "$api/backend/node" "$api/backend/ckpool" "$api/backend/utils"
    cp -R "$REPO/backend/systemd" "$REPO/backend/default-configs" "$api/backend/"
    printf 'exit 0\n' > "$api/backend/utils/install-journald.sh"
    cp "$tmp/update_git.sh" "$api/backend/utils/"
    cp "$tmp/update_system" "$api/backend/"
    printf 'nvm() { :; }\n' > "$root/usr/local/nvm/nvm.sh"
    echo old > "$ui/.next/page"
    if [ -z "${NO_MODULES:-}" ]; then
        mkdir -p "$ui/node_modules/next"
        echo old | tee "$ui/node_modules/.package-lock.json" > "$ui/node_modules/next/version"
    fi
    touch "$ui/package.json" "$ui/package-lock.json" "$ui/.npmrc"
    [ -n "${CUT_OFF:-}" ] && mkdir -p "$ui/.modules-new/node_modules/next" "$ui/.modules-old/next"
    : > "$LOG"
    PATH="$bin:$PATH" bash "$tmp/$1" > "$tmp/out" 2>&1; rc=$?
    page="$(cat "$ui/.next/page" 2>/dev/null)"
    left="$(ls -d "$ui/.next-new" "$ui/.modules-new" "$ui/.modules-old" 2>/dev/null)"
    modules="$(cat "$ui/node_modules/next/version" "$ui/node_modules/.package-lock.json" 2>/dev/null | tr '\n' ' ')"
    touched="$(grep -cE '^(install|systemctl|reboot)' "$LOG")"
    rebooted="$(grep -c '^reboot' "$LOG")"
    restored="$(grep -c '^restore' "$LOG")"
    progress="$(cat "$marker" 2>/dev/null)"
}

for script in update_system update; do
    run "$script"
    check "$script: succeeds and reboots" "0 1" "$rc $rebooted"
    check "$script: new page in place" "new " "$page $left"
    check "$script: new packages in place" "new new " "$modules"
    check "$script: build cache not kept" "" "$(ls -d "$ui/.next/cache" 2>/dev/null)"
    check "$script: old page there during the build" "old page during build: old" "$(grep '^old page' "$LOG")"
    check "$script: code kept" "0" "$restored"

    for step in yarn-apolloapi npm-install yarn-apolloui-v2-build; do
        export BREAK="$step"; run "$script"; unset BREAK
        check "$script, $step fails: reports it" "1 -10" "$rc $progress"
        check "$script, $step fails: old page kept" "old " "$page $left"
        check "$script, $step fails: old packages kept" "old old " "$modules"
        check "$script, $step fails: nothing else touched" "0" "$touched"
        [ "$script" = update ] && check "$script, $step fails: old code restored" "2" "$restored"
    done
done

export CUT_OFF=1; run update_system; unset CUT_OFF
check "leftovers of an update cut off by a power loss: succeeds" "0 new new  " "$rc $modules $left"

export NO_MODULES=1; run update_system; unset NO_MODULES
check "no packages to start from: installs them" "0 new new " "$rc $modules"

export OLD_UI=1; run update_system; unset OLD_UI
check "a UI that ignores NEXT_DIST_DIR keeps its page" "0 new " "$rc $page $left"

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
