#!/bin/bash
# Fetch official Bitcoin Core release binaries into bin/core-<version>/.
#
# Usage: backend/node/fetch_bitcoin_core.sh <version>...
#
# A release is accepted only when its SHA256SUMS carries no bad signature and at
# least MIN_SIGNATURES good signatures from distinct, unexpired keys in
# builder-keys/, and each tarball matches its line in that list. Nothing in the
# repo changes unless every requested version passes.

set -euo pipefail

MIN_SIGNATURES="${MIN_SIGNATURES:-5}"
BASE_URL="https://bitcoincore.org/bin"
ARCHES="aarch64 x86_64"
BINARIES="bitcoind bitcoin-cli"

NODE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KEYS_DIR="$NODE_DIR/builder-keys"
BIN_DIR="$NODE_DIR/bin"

die() { echo "error: $*" >&2; exit 1; }

[ $# -gt 0 ] || die "usage: $0 <version>..."
for v in "$@"; do
    case "$v" in ''|*[!0-9.]*) die "not a release version: $v" ;; esac
done
for tool in curl tar gpg shasum; do
    command -v "$tool" >/dev/null || die "$tool is required"
done
ls "$KEYS_DIR"/*.gpg >/dev/null 2>&1 || die "no keys in $KEYS_DIR"

WORK="$(mktemp -d)"
export GNUPGHOME="$WORK/gnupg"
trap 'gpgconf --kill all >/dev/null 2>&1; rm -rf "$WORK"' EXIT
mkdir -m 700 "$GNUPGHOME"
gpg --batch --quiet --import "$KEYS_DIR"/*.gpg >/dev/null 2>&1 || true
[ "$(gpg --batch --with-colons --list-keys | grep -c '^pub:')" -gt 0 ] || die "could not import $KEYS_DIR"

fetch() { curl -fsSL --retry 3 -o "$2" "$1" || die "could not download $1"; }

for v in "$@"; do
    dl="$WORK/download/$v"
    out="$WORK/out/core-$v"
    mkdir -p "$dl" "$out"
    url="$BASE_URL/bitcoin-core-$v"

    fetch "$url/SHA256SUMS" "$dl/SHA256SUMS"
    fetch "$url/SHA256SUMS.asc" "$dl/SHA256SUMS.asc"

    status="$(gpg --batch --status-fd 1 --verify "$dl/SHA256SUMS.asc" "$dl/SHA256SUMS" 2>/dev/null || true)"
    case "$status" in *"[GNUPG:] BADSIG "*) die "core-$v: SHA256SUMS has a bad signature" ;; esac
    # GOODSIG is only issued for an unexpired, unrevoked key; the VALIDSIG that
    # follows it names the primary key, so a signer with two subkeys counts once.
    signers="$(printf '%s\n' "$status" | awk '
        $2 == "NEWSIG"  { good = 0 }
        $2 == "GOODSIG" { good = 1; uid = $4; for (i = 5; i <= NF; i++) uid = uid " " $i }
        $2 == "VALIDSIG" && good { if (!seen[$NF]++) print uid; good = 0 }
    ')"
    count="$(printf '%s' "$signers" | grep -c . || true)"
    echo "core-$v: $count good signatures"
    printf '%s\n' "$signers" | sed 's/^/    /'
    [ "$count" -ge "$MIN_SIGNATURES" ] || die "core-$v: needs at least $MIN_SIGNATURES good signatures"

    for arch in $ARCHES; do
        tarball="bitcoin-$v-$arch-linux-gnu.tar.gz"
        line="$(awk -v f="$tarball" '$2 == f' "$dl/SHA256SUMS")"
        [ -n "$line" ] || die "core-$v: $tarball is not in SHA256SUMS"
        fetch "$url/$tarball" "$dl/$tarball"
        (cd "$dl" && printf '%s\n' "$line" | shasum -a 256 -c) || die "core-$v: $tarball does not match SHA256SUMS"

        mkdir -p "$out/$arch"
        members=""
        for b in $BINARIES; do members="$members bitcoin-$v/bin/$b"; done
        # shellcheck disable=SC2086
        tar -xzf "$dl/$tarball" -C "$out/$arch" --strip-components=2 $members \
            || die "core-$v: $tarball has no bin/bitcoind or bin/bitcoin-cli"
        for b in $BINARIES; do chmod 755 "$out/$arch/$b"; done
    done

    cp "$dl/SHA256SUMS" "$dl/SHA256SUMS.asc" "$out/"
    files=""
    for arch in $ARCHES; do for b in $BINARIES; do files="$files $arch/$b"; done; done
    # shellcheck disable=SC2086
    (cd "$out" && shasum -a 256 $files > BINARIES.sha256)
done

for v in "$@"; do
    rm -rf "$BIN_DIR/core-$v"
    mv "$WORK/out/core-$v" "$BIN_DIR/core-$v"
    echo "wrote ${BIN_DIR#"$NODE_DIR"/}/core-$v"
done
