#!/bin/bash
# Moves the node and solo mining between mainnet and a test chain.
#
#   node_chain.sh           prints the current chain
#   node_chain.sh <chain>   switches to <chain>, one of CHAINS
#
# Each chain keeps its own ckpool logs and solo best share; while another chain
# runs they are parked in backend/ckpool/logs.<chain>. Run as futurebit: ckpool
# and the API must own what this writes. The services are handled with sudo.
set -eu

CHAINS="main testnet4 regtest"

APOLLO_DIR="${APOLLO_DIR:-/opt/apolloapi}"
CHAIN_FILE="$APOLLO_DIR/backend/node/chain"
LOGS="$APOLLO_DIR/backend/ckpool/logs"
DB="$APOLLO_DIR/futurebit.sqlite"

sql() {
    sqlite3 -bail -cmd ".timeout 15000" "$DB" "$1"
}

current="main"
if [ -s "$CHAIN_FILE" ]; then
    current="$(tr -d '[:space:]' < "$CHAIN_FILE")"
fi

target="${1:-}"
if [ -z "$target" ]; then
    echo "$current"
    exit 0
fi

case " $CHAINS " in
    *" $target "*) ;;
    *)
        echo "Unknown chain '$target'. Use one of: $CHAINS" >&2
        exit 2
        ;;
esac

if [ "$target" = "$current" ]; then
    echo "Already on $current."
    exit 0
fi

if [ "$(id -u)" -eq 0 ]; then
    echo "Run this as futurebit, not root." >&2
    exit 1
fi

if [ -e "$LOGS.$current" ]; then
    echo "$LOGS.$current already exists. Move it aside, then run this again." >&2
    exit 1
fi

trap '[ $? -eq 0 ] || echo "Switch to $target failed. Fix the error above and run this again, or restart the services with: sudo systemctl start node apollo-api" >&2' EXIT

echo "Stopping the API, ckpool and the node (the node can take a few minutes)..."
sudo systemctl stop apollo-api ckpool node

mkdir -p "$LOGS"
sql "SELECT printf('%.17g', best_share), IFNULL(found_at, '') FROM solo_best_share WHERE id = 1;" \
    > "$LOGS/solo_best_share"

best=0
found_at=""
if [ -s "$LOGS.$target/solo_best_share" ]; then
    IFS='|' read -r best found_at < "$LOGS.$target/solo_best_share" || true
fi
case "$best" in ''|*[!0-9.eE+-]*) best=0 ;; esac
case "$found_at" in *[!0-9TZ:.\ -]*) found_at="" ;; esac
found_sql="NULL"
[ -z "$found_at" ] || found_sql="'$found_at'"

# The latest-blocks cache keeps the highest heights, so one chain's blocks would
# hide another's. The API refills it from the node.
sql "BEGIN;
INSERT INTO solo_best_share (id, best_share, found_at) VALUES (1, $best, $found_sql)
  ON CONFLICT(id) DO UPDATE SET best_share = excluded.best_share, found_at = excluded.found_at;
DELETE FROM recent_blocks;
COMMIT;"

mv "$LOGS" "$LOGS.$current"
if [ -d "$LOGS.$target" ]; then
    mv "$LOGS.$target" "$LOGS"
fi

if [ "$target" = "main" ]; then
    rm -f "$CHAIN_FILE"
else
    echo "$target" > "$CHAIN_FILE"
fi

# The API restarts ckpool at startup when solo mining is on.
echo "Starting the node and the API..."
sudo systemctl start node
sudo systemctl start apollo-api
trap - EXIT

echo "Switched from $current to $target."
echo "- Set a $target payout address in Settings > Solo: ckpool refuses addresses from other chains."
if [ "$target" != "main" ]; then
    echo "- Tor and LAN RPC access only apply on mainnet; keep them off while on $target."
fi
