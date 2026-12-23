#!/bin/bash

cd /opt/apolloapi/backend/apollo-miner || exit 1

ARMBIAN_RELEASE="/etc/armbian-release"
if [[ -r "$ARMBIAN_RELEASE" ]]; then
    . "$ARMBIAN_RELEASE"
fi

# The next stop owes a full shutdown (see miner_stop.sh --if-owed).
rm -f /run/apollo-miner.stopped

settings3=""
[[ -r miner_config3 ]] && settings3=$(<miner_config3)

# The legacy binaries start only after the 35 s wait below, and a settings save
# (new pool, new payout address) can rewrite miner_config during it. Read it
# right before the legacy boards start, never at the top.
load_settings()
{
    settings=""
    [[ -r miner_config ]] && settings=$(<miner_config)
    # A miner_config written by 2.1.2 keeps the power mode in its own file.
    if [[ -n "$settings" && "$settings" != *" -powermode "* && -r mode ]]; then
        settings+=" -powermode $(<mode)"
    fi
}

start_hashboards()
{
    load_settings
    while [[ -n "${1:-}" ]]; do
        local port="$1"
        local boardType
        boardType=$(./apollo-helper -s "$port")

        if [[ "$boardType" == *"Apollo-BTC"* || "$boardType" == *"RD6"* ]]; then
            screen -dmS miner ./futurebit-miner -comport "$port" -ao_mode 1 $settings
        elif [[ "$boardType" == *"Apollo-2"* ]]; then
            screen -dmS miner ./futurebit-miner-v2 -comport "$port" -ao_mode 1 $settings
        else
            echo "unknown USB board"
        fi

        sleep 1
        shift
    done
}

start_external_hashboards()
{
    local ports=(/dev/ttyACM*)
    if [[ -e ${ports[0]} ]]; then
        start_hashboards "${ports[@]}"
    fi
}

# Clear old Apollo I/II stat files without deleting Apollo III stats.
rm -f apollo-miner.* apollo-miner-v*.*

case "${BOARD_NAME:-}" in
    "Apollo 3")
        # Start the internal miner immediately, then wait for external USB miners.
        screen -dmS miner ./futurebit-miner-v3 $settings3
        sleep 35
        ;;
    "Apollo 3 Standard")
        # Without -mcu 4 the miner drives the Rock (MCU 3) UART and GPIO lines,
        # which are other pins on this controller.
        screen -dmS miner ./futurebit-miner-v3 -mcu 4 $settings3
        sleep 35
        ;;
    "Solo Node")
        # Solo Node only needs to wait for external USB miners.
        sleep 35
        ;;
    *)
        # Reset the internal hashboard.
        gpio write 0 0
        sleep .5
        gpio write 0 1

        sleep 35

        # Start the internal hashboard.
        load_settings
        boardType=$(./apollo-helper -s /dev/ttyS1)

        if [[ "$boardType" == *"Apollo-BTC"* || "$boardType" == *"RD6"* ]]; then
            screen -dmS miner ./futurebit-miner -comport /dev/ttyS1 -ao_mode 1 $settings
        elif [[ "$boardType" == *"Apollo-2"* ]]; then
            screen -dmS miner ./futurebit-miner-v2 -comport /dev/ttyS1 -ao_mode 1 $settings
        else
            echo "internal board error"
        fi
        ;;
esac

# Find and start external hashboards.
start_external_hashboards

echo "Started"
