#!/bin/bash
# utils/node_chain.sh, run for real against a temporary install: a real sqlite3
# database, and stub sudo/systemctl that only record what they were asked.
#
# Run: bash tests/node_chain.test.sh   (bash 3.2 and 5)

set -u
SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/backend/utils/node_chain.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

pass=0; fail=0
check() {
    if [ "$2" = "$3" ]; then pass=$((pass + 1)); printf '  ok   %s\n' "$1"
    else fail=$((fail + 1)); printf '  FAIL %s — expected [%s], got [%s]\n' "$1" "$2" "$3"; fi
}

mkdir -p "$tmp/bin"
cat > "$tmp/bin/sudo" <<'STUB'
#!/bin/bash
exec "$@"
STUB
cat > "$tmp/bin/systemctl" <<'STUB'
#!/bin/bash
echo "systemctl $*" >> "$STUB_LOG"
STUB
chmod +x "$tmp/bin/sudo" "$tmp/bin/systemctl"

export APOLLO_DIR="$tmp/apollo" PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/systemctl.log"
LOGS="$APOLLO_DIR/backend/ckpool/logs"
FLAG="$APOLLO_DIR/backend/node/chain"
DB="$APOLLO_DIR/futurebit.sqlite"

mkdir -p "$APOLLO_DIR/backend/node" "$LOGS/pool"
echo "mainnet pool" > "$LOGS/pool/pool.status"
sqlite3 "$DB" "CREATE TABLE solo_best_share (id integer PRIMARY KEY, best_share float NOT NULL DEFAULT 0, found_at datetime);
INSERT INTO solo_best_share VALUES (1, 123456789.123, '2026-09-12T22:15:00.000Z');
CREATE TABLE recent_blocks (height integer);
INSERT INTO recent_blocks VALUES (960000);"

row() { sqlite3 "$DB" "SELECT best_share || ' ' || IFNULL(found_at, 'NULL') FROM solo_best_share WHERE id = 1;"; }
blocks() { sqlite3 "$DB" "SELECT COUNT(*) FROM recent_blocks;"; }
exists() { [ -e "$1" ] && echo 1 || echo 0; }
switch() { : > "$STUB_LOG"; bash "$SCRIPT" "$@" >"$tmp/out" 2>"$tmp/err"; echo $?; }

SERVICES="systemctl stop apollo-api ckpool node
systemctl start node
systemctl start apollo-api"

# 1. Read-only and refused calls touch nothing.
check "no argument prints mainnet"                "main" "$(bash "$SCRIPT")"
rc="$(switch signet)"
check "unknown chain: refused"                    "2" "$rc"
check "unknown chain: no service touched"         "" "$(cat "$STUB_LOG")"
check "unknown chain: no flag written"            "0" "$(exists "$FLAG")"
rc="$(switch main)"
check "current chain: exits 0"                    "0" "$rc"
check "current chain: no service touched"         "" "$(cat "$STUB_LOG")"

# 2. First visit to testnet4: mainnet parked, a zero record, an empty block cache.
rc="$(switch testnet4)"
check "to testnet4: exits 0"                      "0" "$rc"
check "to testnet4: services stopped, then started" "$SERVICES" "$(cat "$STUB_LOG")"
check "to testnet4: flag written"                 "testnet4" "$(cat "$FLAG")"
check "to testnet4: prints the new chain"         "testnet4" "$(bash "$SCRIPT")"
check "to testnet4: mainnet logs parked"          "mainnet pool" "$(cat "$LOGS.main/pool/pool.status")"
check "to testnet4: no logs on a first visit"     "0" "$(exists "$LOGS")"
check "to testnet4: record starts from zero"      "0.0 NULL" "$(row)"
check "to testnet4: block cache cleared"          "0" "$(blocks)"

# testnet4 mining leaves its own logs, record and blocks.
mkdir -p "$LOGS/pool"
echo "testnet pool" > "$LOGS/pool/pool.status"
sqlite3 "$DB" "UPDATE solo_best_share SET best_share = 5000, found_at = '2026-12-04T10:00:00.000Z';
INSERT INTO recent_blocks VALUES (120000);"

# 3. Back to mainnet: everything mainnet had comes back.
rc="$(switch main)"
check "to main: exits 0"                          "0" "$rc"
check "to main: services stopped, then started"   "$SERVICES" "$(cat "$STUB_LOG")"
check "to main: flag removed"                     "0" "$(exists "$FLAG")"
check "to main: mainnet logs restored"            "mainnet pool" "$(cat "$LOGS/pool/pool.status")"
check "to main: nothing left parked for main"     "0" "$(exists "$LOGS.main")"
check "to main: testnet4 logs parked"             "testnet pool" "$(cat "$LOGS.testnet4/pool/pool.status")"
check "to main: mainnet record and date restored" "123456789.123 2026-09-12T22:15:00.000Z" "$(row)"
check "to main: block cache cleared"              "0" "$(blocks)"

# 4. A second visit to testnet4 resumes its own record.
rc="$(switch testnet4)"
check "testnet4 again: exits 0"                   "0" "$rc"
check "testnet4 again: its logs restored"         "testnet pool" "$(cat "$LOGS/pool/pool.status")"
check "testnet4 again: its record restored"       "5000.0 2026-12-04T10:00:00.000Z" "$(row)"

# 5. Parked logs already there for the current chain: refused before stopping anything.
mkdir -p "$LOGS.testnet4"
rc="$(switch regtest)"
check "parked logs in the way: refused"           "1" "$rc"
check "parked logs in the way: no service touched" "" "$(cat "$STUB_LOG")"
check "parked logs in the way: flag unchanged"    "testnet4" "$(cat "$FLAG")"
rmdir "$LOGS.testnet4"

# 6. A failed database write leaves the folders, the flag and the record alone.
sqlite3 "$DB" "DROP TABLE recent_blocks;"
rc="$(switch regtest)"
check "failed write: exits non-zero"              "1" "$([ "$rc" -ne 0 ] && echo 1 || echo 0)"
check "failed write: flag unchanged"              "testnet4" "$(cat "$FLAG")"
check "failed write: logs not moved"              "testnet pool" "$(cat "$LOGS/pool/pool.status")"
check "failed write: record unchanged"            "5000.0 2026-12-04T10:00:00.000Z" "$(row)"
check "failed write: says the switch failed"      "1" "$(grep -c "Switch to regtest failed" "$tmp/err")"

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
