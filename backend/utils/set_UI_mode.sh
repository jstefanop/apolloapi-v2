#!/bin/bash

ENV_FILE="/opt/apolloapi/apolloui-v2/.env"
ARMBIAN_RELEASE="/etc/armbian-release"

if [[ -r "$ARMBIAN_RELEASE" ]]; then
    . "$ARMBIAN_RELEASE"
fi

set_env_var() {
    local key="$1"
    local value="$2"
    if grep -q "^${key}=" "$ENV_FILE"; then
        sed -i "s|^${key}=.*|${key}=\"${value}\"|" "$ENV_FILE"
    else
        echo "${key}=\"${value}\"" >> "$ENV_FILE"
    fi
}

remove_env_var() {
    local key="$1"
    sed -i "/^${key}=/d" "$ENV_FILE"
}

# Apollo BTC/II units plugged into the USB ports. Returns 0 when one is found.
set_usb_miners() {
    local port boardType
    for port in /dev/ttyACM*; do
        [[ -e "$port" ]] || continue
        echo "Checking $port"
        boardType=$(/opt/apolloapi/backend/apollo-miner/apollo-helper -s "$port" 2>/dev/null)
        if [[ "$boardType" == *"Apollo-BTC"* ||
              "$boardType" == *"RD6"* ||
              "$boardType" == *"Apollo-2"* ]]; then
            set_env_var "NEXT_PUBLIC_USB_MINERS" "true"
            echo "Detected USB miner"
            return 0
        fi
    done
    remove_env_var "NEXT_PUBLIC_USB_MINERS"
    echo "No USB miner detected"
    return 1
}

# NEXT_PUBLIC_DEVICE_TYPE is always written, never removed: without it the UI
# falls back to the value inlined when it was built.
case "${BOARD_NAME:-}" in
    "Apollo 3")
        set_env_var "NEXT_PUBLIC_CHASSIS" "apollo-iii"
        echo "Detected Apollo III chassis"
        set_env_var "NEXT_PUBLIC_DEVICE_TYPE" "miner"
        set_usb_miners
        ;;
    "Apollo 3 Standard")
        set_env_var "NEXT_PUBLIC_CHASSIS" "apollo-iii-standard"
        echo "Detected Apollo III Standard chassis"
        set_env_var "NEXT_PUBLIC_DEVICE_TYPE" "miner"
        set_usb_miners
        ;;
    "Solo Node")
        set_env_var "NEXT_PUBLIC_CHASSIS" "solo-node"
        echo "Detected Solo Node chassis"
        # The miner UI is only needed for USB miners plugged into it.
        if set_usb_miners; then
            set_env_var "NEXT_PUBLIC_DEVICE_TYPE" "miner"
        else
            set_env_var "NEXT_PUBLIC_DEVICE_TYPE" "solo-node"
        fi
        ;;
    *)
        echo "Unsupported BOARD_NAME: ${BOARD_NAME:-unset}" >&2
        exit 1
        ;;
esac

echo "Done."
