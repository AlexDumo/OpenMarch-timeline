#!/usr/bin/env bash
# TEMPORARY: the Snap test. Each check prints PASS or FAIL and each observation INFO; the summary
# collects them. Runs on ubuntu-latest after the workflow built the Snap like the release does.
set -uo pipefail

R="$RUNNER_TEMP/results"
DRIVE=".github/snap-test/drive.mjs"
mkdir -p "$R"
SUMMARY="$R/summary.md"
echo "# Snap test ($(uname -m), $(. /etc/os-release; echo "$PRETTY_NAME"), snapd $(snap version | awk '/^snapd/{print $2}'))" > "$SUMMARY"
check() { # check "<what>" <command...>
    local what="$1"; shift
    if "$@" >> "$R/checks.log" 2>&1; then echo "- PASS: $what" | tee -a "$SUMMARY"
    else echo "- FAIL: $what" | tee -a "$SUMMARY"; fi
}
info() { echo "- INFO: $*" | tee -a "$SUMMARY"; }
wait_for() { # wait_for <seconds> <command...>
    local t="$1"; shift
    for _ in $(seq "$t"); do "$@" && return 0; sleep 1; done; return 1
}
cdp_up() { curl -fs -m 5 http://127.0.0.1:9333/json/version > /dev/null; }
field() { grep -o "\"$1\":[^,}]*" | head -1 | cut -d: -f2- | tr -d '"'; }
START=$(date '+%Y-%m-%d %H:%M:%S')

SNAP_FILE=$(find apps/desktop/release -name "*.snap" | head -1)
check "the release command built a .snap" test -f "$SNAP_FILE"
[ -f "$SNAP_FILE" ] || { cat "$SUMMARY" >> "$GITHUB_STEP_SUMMARY"; exit 1; }
find apps/desktop/release -maxdepth 2 -ls > "$R/release-files.txt"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb imagemagick xdotool dbus-x11 squashfs-tools libglib2.0-bin desktop-file-utils > "$R/apt-tools.log" 2>&1
unsquashfs -cat "$SNAP_FILE" meta/snap.yaml > "$R/snap.yaml"
NAME=$(awk '/^name:/{print $2}' "$R/snap.yaml")
info "snap.yaml: name $NAME, base $(awk '/^base:/{print $2}' "$R/snap.yaml"), confinement $(awk '/^confinement:/{print $2}' "$R/snap.yaml"), grade $(awk '/^grade:/{print $2}' "$R/snap.yaml"), version $(awk '/^version:/{print $2}' "$R/snap.yaml")"

check "snap install --dangerous succeeds" sudo snap install --dangerous "$SNAP_FILE"
snap list "$NAME" | tee "$R/snap-list.txt"
snap connections "$NAME" | tee "$R/connections.txt"
info "connected: $(awk 'NR>1 && $3!="-"{print $1}' "$R/connections.txt" | sed 's/^[^:]*://' | sort -u | tr '\n' ' ')"
info "not connected: $(awk 'NR>1 && $3=="-"{print $1}' "$R/connections.txt" | sed 's/^[^:]*://' | sort -u | tr '\n' ' ')"

# A desktop session like a person's: a systemd user session (snap run puts the app in its own
# scope through it), its session bus and an X display
sudo loginctl enable-linger "$USER"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
wait_for 30 test -S "$XDG_RUNTIME_DIR/bus"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
systemctl --user is-system-running > "$R/user-session.txt" 2>&1
Xvfb :99 -screen 0 1440x900x24 > /dev/null 2>&1 &
export DISPLAY=:99
systemctl --user import-environment DISPLAY
sleep 2

# Where the Snap's graphics drivers come from
{
    echo "== host gnome-3-28-1804 dri"; ls /snap/gnome-3-28-1804/current/usr/lib/x86_64-linux-gnu/dri 2>&1 | head -40
    echo "== inside the snap"; snap run --shell "$NAME" -c 'ls $SNAP/gnome-platform/usr/lib/x86_64-linux-gnu/dri; echo LD_LIBRARY_PATH=$LD_LIBRARY_PATH; echo LIBGL_DRIVERS_PATH=$LIBGL_DRIVERS_PATH' 2>&1 | head -60
    echo "== snap list"; snap list
} > "$R/graphics.txt" 2>&1

launch() { # launch <log> [args...]
    local log="$1"; shift
    LIBGL_DEBUG=verbose EGL_LOG_LEVEL=debug nohup "/snap/bin/$NAME" --remote-debugging-port=9333 "$@" > "$R/$log" 2>&1 &
}
# Anchored so the patterns never match this script's own shells
app_down() { ! pgrep -f "^/snap/$NAME/" > /dev/null; }
stop_app() { pkill -f "^/snap/$NAME/"; wait_for 20 app_down; }

# 1. Launch with strict confinement, as a person would
launch app-launch.log
sleep 5
if wait_for 90 cdp_up; then
    echo "- PASS: launches under strict confinement" | tee -a "$SUMMARY"
    import -display :99 -window root "$R/launch-screen.png" 2>/dev/null
else
    # The test drives the app through a debug port; if strict confinement blocks the port
    # (not something users need), carry on in devmode, where AppArmor logs what it would block
    import -display :99 -window root "$R/launch-screen-strict.png" 2>/dev/null
    pgrep -af "^/snap/$NAME/" > "$R/strict-processes.txt"
    echo "- FAIL: debug port under strict confinement (window: launch-screen-strict.png, processes: $(wc -l < "$R/strict-processes.txt")); the rest runs in devmode" | tee -a "$SUMMARY"
    stop_app
    sudo snap install --dangerous --devmode "$SNAP_FILE"
    launch app-launch-devmode.log
    wait_for 90 cdp_up
    import -display :99 -window root "$R/launch-screen.png" 2>/dev/null
fi
node "$DRIVE" info 2>&1 | tee "$R/drive-info.txt"
check "updates say the Snap Store updates it" grep -q '"reason":"snap"' "$R/drive-info.txt"
info "documents folder: $(grep ' documents ' "$R/drive-info.txt" | cut -d' ' -f3-)"
info "renderer: $(grep ' renderer ' "$R/drive-info.txt" | cut -d' ' -f3-)"
info "audio context: $(grep ' audio ' "$R/drive-info.txt" | cut -d' ' -f3-)"

# 2. Create a show in the real home folder, change it and save
mkdir -p "$HOME/Shows"
node "$DRIVE" create "$HOME/Shows/Show A.dots" 2>&1 | tee "$R/drive-create.txt"
check "creates a show in ~/Shows" test -s "$HOME/Shows/Show A.dots"
node "$DRIVE" info 2>&1 | tee "$R/drive-show.txt"
info "renderer with a show open: $(grep ' renderer ' "$R/drive-show.txt" | cut -d' ' -f3-)"
node "$DRIVE" edit-save 2>&1 | tee "$R/drive-save.txt"
sleep 3
check "saves a change into ~/Shows/Show A.dots" python3 -c "
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
rows = db.execute('SELECT note FROM snap_test').fetchall()
assert rows == [('saved from the Snap',)], rows
" "$HOME/Shows/Show A.dots"
cp "$HOME/Shows/Show A.dots" "$HOME/Shows/Show B.dots"

# 3. The Open dialog (no portal on a runner, so it's the GTK one): open Show B with it
node "$DRIVE" open-dialog 2>&1 | tee "$R/drive-dialog.txt"
sleep 5
import -display :99 -window root "$R/open-dialog.png" 2>/dev/null
xdotool search --onlyvisible --name '.' getwindowname %@ > "$R/windows.txt" 2>&1
W=$(xdotool search --onlyvisible --name '^Open' | head -1)
if [ -n "$W" ]; then
    xdotool windowfocus --sync "$W"; sleep 1
    xdotool key --window "$W" ctrl+l; sleep 1
    xdotool type --window "$W" --delay 30 "$HOME/Shows/Show B.dots"; sleep 1
    xdotool key --window "$W" Return
    sleep 8
    import -display :99 -window root "$R/after-dialog.png" 2>/dev/null
    node "$DRIVE" info 2>&1 | tee "$R/drive-after-dialog.txt"
    check "the Open dialog opens ~/Shows/Show B.dots" grep -q 'showPath "[^"]*Show B.dots"' "$R/drive-after-dialog.txt"
else
    echo "- FAIL: the Open dialog (no Open window; see open-dialog.png)" | tee -a "$SUMMARY"
fi

# 4. Open a show by its path, as Recent files does
node "$DRIVE" open "$HOME/Shows/Show A.dots" 2>&1 | tee "$R/drive-open.txt"
check "opens ~/Shows/Show A.dots from Recent files" grep -q 'showPath "[^"]*Show A.dots"' "$R/drive-open.txt"
import -display :99 -window root "$R/show-open.png" 2>/dev/null

# 5. Places a strict Snap can't reach without extra permissions
mkdir -p "$HOME/.hidden-shows"
cp "$HOME/Shows/Show A.dots" "$HOME/.hidden-shows/Hidden.dots"
node "$DRIVE" open "$HOME/.hidden-shows/Hidden.dots" 2>&1 | tee "$R/drive-open-hidden.txt"
info "show in a hidden folder (~/.hidden-shows): $(grep -E ' (result|showPath) ' "$R/drive-open-hidden.txt" | cut -d' ' -f2- | tr '\n' ' ')"
sudo mkdir -p "/media/$USER/USB"
sudo cp "$HOME/Shows/Show A.dots" "/media/$USER/USB/USB Show.dots"
sudo chown -R "$USER" "/media/$USER/USB"
node "$DRIVE" open "/media/$USER/USB/USB Show.dots" 2>&1 | tee "$R/drive-open-usb.txt"
info "show on a USB drive (/media): $(grep -E ' (result|showPath) ' "$R/drive-open-usb.txt" | cut -d' ' -f2- | tr '\n' ' ')"

# 6. Double-click a show in the file manager
stop_app
DESKTOP=$(ls /var/lib/snapd/desktop/applications/*.desktop 2>/dev/null | head -1)
grep -E '^(Exec|MimeType|Icon)' "$DESKTOP" | tee "$R/desktop-entry.txt"
check "desktop entry lists the .dots type" grep -q "application/x-openmarch-dots" "$R/desktop-entry.txt"
gio info -a standard::content-type "$HOME/Shows/Show A.dots" | tee "$R/gio-type.txt"
gio mime application/x-openmarch-dots | tee "$R/gio-mime.txt"
check ".dots files are application/x-openmarch-dots" grep -q "application/x-openmarch-dots" "$R/gio-type.txt"
check "OpenMarch is the default app for .dots" grep -qi "Default application.*$NAME" "$R/gio-mime.txt"
gio open "$HOME/Shows/Show A.dots" > "$R/gio-open.log" 2>&1
sleep 30
ps -o args= -p "$(pgrep -o -f "^/snap/$NAME/")" 2>/dev/null | tee "$R/opened-args.txt"
check "double-click passes the show to OpenMarch" grep -q "Show A.dots" "$R/opened-args.txt"
import -display :99 -window root "$R/opened-show.png" 2>/dev/null
stop_app

# 7. What the confinement blocked
sudo journalctl -k --since "$START" --no-pager | grep -E 'apparmor="(DENIED|ALLOWED)"|type=1326' > "$R/denials.txt"
info "AppArmor/seccomp denials: $(wc -l < "$R/denials.txt") (top: $(grep -o 'name="[^"]*"\|syscall=[0-9]*' "$R/denials.txt" | sort | uniq -c | sort -rn | head -8 | awk '{print $2"×"$1}' | tr '\n' ' '))"
sudo snap logs "$NAME" -n 200 > "$R/snap-logs.txt" 2>&1

cat "$SUMMARY" >> "$GITHUB_STEP_SUMMARY"
! grep -q "FAIL" "$SUMMARY"
