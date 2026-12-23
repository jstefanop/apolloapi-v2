#!/bin/bash
# Run once, at the end of first_run. The MCU 3 image is built as an Apollo III;
# a unit with no hashboard DCDC on i2c-3 is a Solo Node, so it is renamed here
# and rebooted, which brings every service up under the new board name and
# hostname.

ROOT="${DETECT_BOARD_ROOT:-}"
ARMBIAN_RELEASE="$ROOT/etc/armbian-release"
ARMBIAN_IMAGE_RELEASE="$ROOT/etc/armbian-image-release"
HOSTS_FILE="$ROOT/etc/hosts"
DESKTOP_DIR="$ROOT/home/futurebit/Desktop"
DOCS_DIR="$ROOT/opt/apolloapi/docs"
I2C_BUS=3
SOLO_HOSTNAME=futurebit-solo-node

BOARD=$(. "$ARMBIAN_RELEASE" 2>/dev/null; echo "${BOARD_NAME:-}")
[ "$BOARD" = "Apollo 3" ] || exit 0

if [ ! -e "$ROOT/dev/i2c-$I2C_BUS" ] || ! command -v i2cget >/dev/null 2>&1; then
    echo "detect_board: no /dev/i2c-$I2C_BUS or i2cget; leaving this unit as an Apollo III" >&2
    exit 0
fi

# Either half of the SIC450 DCDC (0x11, 0x14) answering PMBUS_REVISION means a
# hashboard is fitted. The PMBus answers while the DCDC is still switched off.
hashboard_answers() {
    i2cget -y "$I2C_BUS" 0x11 0x98 >/dev/null 2>&1 ||
        i2cget -y "$I2C_BUS" 0x14 0x98 >/dev/null 2>&1
}

for attempt in 1 2 3; do
    hashboard_answers && exit 0
    [ "$attempt" -lt 3 ] && sleep 1
done

echo "detect_board: no hashboard on i2c-$I2C_BUS; setting this unit up as a Solo Node"

# Not sed -i, which BSD sed reads differently. cat keeps the file's owner and mode.
rewrite() {
    sed "$1" "$2" > "$2.new" && cat "$2.new" > "$2"
    rm -f "$2.new"
}

for release in "$ARMBIAN_RELEASE" "$ARMBIAN_IMAGE_RELEASE"; do
    [ -f "$release" ] && rewrite 's/^BOARD_NAME=.*/BOARD_NAME="Solo Node"/' "$release"
done

hostnamectl set-hostname "$SOLO_HOSTNAME"
rewrite "s/^\(127\.0\.1\.1[[:space:]]\{1,\}\)[^[:space:]#]*/\1$SOLO_HOSTNAME/" "$HOSTS_FILE"

rm -f "$DESKTOP_DIR/FutureBit-Apollo-III-Guide.pdf"
cp "$DOCS_DIR/FutureBit-Solo-Node-Guide.pdf" "$DESKTOP_DIR/"

systemctl reboot
