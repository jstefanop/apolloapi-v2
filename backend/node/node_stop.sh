#!/bin/bash
set -e

DATADIR="/media/nvme/Bitcoin"
PATTERN="bitcoind.*datadir=$DATADIR"
TIMEOUT=600   # seconds to wait (10 minutes)

log() { echo "[node-stop] $*" >&2; }

if pgrep -f "$PATTERN" >/dev/null 2>&1; then
    # Ask bitcoind to exit cleanly via SIGTERM
    log "Sending SIGTERM to bitcoind"
    pkill -TERM -f "$PATTERN" 2>/dev/null || true
    SECONDS=0

    # Make sure bitcoind exits cleanly during heavy dbcache flushes. A stop that
    # outlasts this wait is reported by systemd (TimeoutStopSec).
    for ((i=0; i<TIMEOUT; i++)); do
        if ! pgrep -f "$PATTERN" >/dev/null 2>&1; then
            log "bitcoind exited after ${SECONDS}s"
            break
        fi
        if [ "$i" -gt 0 ] && [ $((i % 60)) -eq 0 ]; then
            log "bitcoind still shutting down after ${SECONDS}s"
        fi
        sleep 1
    done
else
    log "bitcoind is not running"
fi

screen -X -S node quit 2>/dev/null || true

exit 0

