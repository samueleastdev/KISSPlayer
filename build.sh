#!/bin/bash
#
# KissPlayer device harness: build, package and deploy the probe to a real TV.
#
# Shape deliberately matches the OTNetAI build.sh so the muscle memory
# transfers: ./build.sh <target> [run].
#
# No credentials anywhere in this file. Device-specific config lives in
# platforms/harness/local-config.js, which is gitignored.

set -o pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; DIM='\033[2m'; NC='\033[0m'

BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
PLAT="$BASE_DIR/platforms"
BUILD="$PLAT/build"
RUN=false
PORT="${KISS_PORT:-8080}"
COLLECT_PORT="${KISS_COLLECT_PORT:-8099}"

TIZEN_APP_ID="KPr0bE9xZq.KissProbe"
TIZEN_PKG_ID="KPr0bE9xZq"
LG_APP_ID="com.kissplayer.probe"

# Node 20 for the ares CLI: it breaks on newer Node with
# "isDate is not a function". Same workaround as OTNetAI.
ares_env() {
    if [ -d "$HOME/.nvm/versions/node/v20.20.1" ]; then
        PATH="$HOME/.nvm/versions/node/v20.20.1/bin:$PATH" "$@"
    else
        "$@"
    fi
}

lan_ip() {
    local ip
    ip=$(ipconfig getifaddr en0 2>/dev/null)
    [ -z "$ip" ] && ip=$(ipconfig getifaddr en1 2>/dev/null)
    [ -z "$ip" ] && ip=$(hostname -I 2>/dev/null | awk '{print $1}')
    echo "$ip"
}

usage() {
    cat <<EOF
Usage: $0 <target> [run] [options]

Packaged app targets (install onto the device):
  tizen         Samsung TV. Packages a signed .wgt, installs, launches.
  lg            LG webOS TV. Packages an .ipk, installs, launches.
  ios           iPhone / iPad. Same Swift probe and the same AVPlayer stack
                as appletv, second target in the same Xcode project.
  appletv       Apple TV. Native Swift probe - tvOS has no WebKit, so the
                web harness cannot run there. Needs xcodegen.
  vega          Amazon Vega (the new Fire TV OS). Linux + React Native, with
                a WebView, so the harness runs unchanged. Needs the Vega SDK.
  exoplayer     Android TV / Fire TV, native Media3 client. No WebView.
  roku          Roku channel. BrightScript, its own player.

Browser targets (the device opens a URL this machine serves):
  vidaa         Hisense VIDAA. Prints the URL to type into the TV browser.
  androidtv     Android TV / Google TV. 'run' pushes the URL via adb.
  firetv        Fire TV. Same as androidtv (Silk or Chrome).
  hbbtv         HbbTV device. Prints the URL.
  web           Desktop and mobile browsers.

Utilities:
  serve         Serve the harness over plain http on the LAN and stop.
  collect       Run a throwaway report collector for the 'POST' button.
  streams       Re-verify every URL in platforms/streams.json.
  validate-reports  Check committed reports against the probe contract.
  secrets       Scan every tracked file for credential shapes and device
                addresses. A floor, not a guarantee.
  parity        Check every client against contracts/client-parity.
  api-shape     Check every client's embedder-facing API against
                contracts/player-api.
  scheduler     Check the one scheduler loop against contracts/scheduler.
  buffer        Check buffer targets against contracts/buffer.
  profile       Check the device profile against contracts/device-profile.
  mediatailor   Check MediaTailor SSAI against contracts/mediatailor.
  abr           Check rendition selection against contracts/abr.
  drm-continuity  Check licence continuity across advert breaks against
                contracts/drm-continuity.
  resilience    Check retry and recovery against contracts/resilience.
  catalogue     Check every client is reading the ONE demo catalogue.
  conformance   Run the contract conformance cases.

Options:
  run                 Install and launch (packaged targets), or push the URL
                      (androidtv/firetv). Without it you get a build only.
  -p, --port=N        Harness port. Default $PORT.
  -d, --device=ID     adb device for androidtv/firetv.
  -t, --target=NAME   Tizen sdb target, or webOS device name. Without it,
                      whatever is connected.

Environment (none committed — all of these are machine- or house-specific):
  KISS_BEACON         Where the app reports. On a retail TV there is no
                      console, no inspector and no dlog, so without this a
                      blank screen tells you nothing. Run './build.sh collect'
                      and pass the URL it prints.
  KISS_COLLECT_PORT   Collector port. Default $COLLECT_PORT. Change it if
                      something else already holds that port; KISS_BEACON
                      must then use the same number.
  KISS_TIZEN_HOST     TV address, e.g. 192.0.2.20. Reconnects sdb, which
                      forgets the set every time it sleeps.
  KISS_TIZEN_AUTHOR_PW  Signing password. Unset, the CLI prompts.
  KISS_WEBOS_DEVICE   Registered webOS device name.
  KISS_APPLE_TEAM     Apple Team ID for signing. Defaults to appleTeam in
                      platforms/apple/local-config.json, which is gitignored
                      because it is an account identifier, not project config.
  KISS_ADB_DEVICE     adb device for any Android target. --device overrides it,
                      and with several attached it is worth passing explicitly.

Why plain http, not https: the DASH ad-period test stream
(dash-vod-multiperiod-ads) resolves its middle period over http://. Served
over https the browser blocks it as mixed content and the ad period silently
resolves empty. Serving the harness over http keeps that test honest.

Examples:
  $0 tizen run
  $0 lg run
  $0 androidtv run
  $0 serve
  $0 streams
EOF
    exit 1
}

[ $# -eq 0 ] && usage

TARGET="$1"; shift
ADB_DEVICE=""
DEV_TARGET=""

while [ $# -gt 0 ]; do
    case "$1" in
        run) RUN=true ;;
        -p=*|--port=*) PORT="${1#*=}" ;;
        -p|--port) shift; PORT="$1" ;;
        -d=*|--device=*) ADB_DEVICE="${1#*=}" ;;
        -d|--device) shift; ADB_DEVICE="$1" ;;
        -t=*|--target=*) DEV_TARGET="${1#*=}" ;;
        -t|--target) shift; DEV_TARGET="$1" ;;
        -h|--help) usage ;;
        *) echo -e "${RED}Unknown option: $1${NC}"; usage ;;
    esac
    shift
done

# ---------------------------------------------------------------------------
# Staging. Every target builds from the same staged folder: the harness plus
# streams.json. There is no bundler and no dependency on purpose — the probe
# must run on a 2016 TV, and a build step is one more thing to be wrong.
# ---------------------------------------------------------------------------
stage() {
    local out="$1"; shift
    echo -e "${GREEN}Staging harness -> ${out#$BASE_DIR/}${NC}"
    rm -rf "$out"
    mkdir -p "$out"
    # The player, then the probe app that embeds it. Two directories, one
    # flat staged folder, so the pages keep referencing bare filenames.
    cp "$BASE_DIR/src/web/"*.js "$out/" 2>/dev/null
    cp "$PLAT/harness/"*.html "$PLAT/harness/"*.css "$PLAT/harness/"*.js "$out/" 2>/dev/null
    # local-config.example.js is a template, not something to ship.
    rm -f "$out/local-config.example.js"
    cp "$PLAT/streams.json" "$out/"
    # Carry a real local-config.js if the developer has one.
    if [ -f "$PLAT/harness/local-config.js" ]; then
        cp "$PLAT/harness/local-config.js" "$out/"
        echo -e "${DIM}  included local-config.js (gitignored, not committed)${NC}"
    else
        # The page loads this unconditionally; an absent file is a 404 the
        # fault handler would report as a resource failure. Ship an empty one.
        echo '/* no local config */' > "$out/local-config.js"
    fi

    # Inline the catalogue. A packaged widget runs from file://, where an XHR
    # for a sibling file is not reliable, and a silent failure there looks
    # like a broken harness rather than a missing catalogue.
    STREAMS_SRC="$PLAT/streams.json" STAGE_OUT="$out" python3 - <<'PY'
import json, os
src, out = os.environ['STREAMS_SRC'], os.environ['STAGE_OUT']
data = json.load(open(src))
demo = json.load(open(os.path.join(os.path.dirname(src), 'demo-items.json')))
with open(os.path.join(out, 'streams-inline.js'), 'w') as f:
    f.write('/* Generated at stage time from platforms/streams.json and\n')
    f.write('   platforms/demo-items.json. Both harnesses read the same two\n')
    f.write('   files; see contracts/demo-layout. */\n')
    f.write('window.KISS_STREAMS = ')
    json.dump(data, f, separators=(',', ':'))
    f.write(';\n')
    f.write('window.KISS_DEMO = ')
    json.dump(demo, f, separators=(',', ':'))
    f.write(';\n')
# Every page gets the same treatment. The demo page needs the catalogue and
# the beacon exactly as much as the probe does, and substituting only
# index.html left it with neither on a packaged widget -- an empty stream list
# and no way to report why.
beacon = os.environ.get('KISS_BEACON', '').strip()
# KISS_START names a page and, after it, what to do on that page. The
# directive travels as a <meta>, not in the URL, because a packaged target
# may keep neither half of a URL: Tizen drops BOTH the fragment and the
# query from <content src> in config.xml, so on a 2017 Samsung the probe
# ran and no autostart fired. A meta tag is in the document, so it survives
# every packaging.
start = os.environ.get('KISS_START', '').strip()
autostart = ''
for sep in ('#', '?'):
    if sep in start:
        autostart = start.split(sep, 1)[1]
        break
pages = [f for f in ('index.html', 'player.html')
         if os.path.exists(os.path.join(out, f))]
for name in pages:
    page = os.path.join(out, name)
    html = open(page).read()
    html = html.replace('<!-- KISS_STREAMS_INLINE -->',
                        '<script src="streams-inline.js"></script>')
    if beacon:
        html = html.replace('<!-- KISS_BEACON_META -->',
                            '<meta name="kiss-beacon" content="%s">' % beacon)
    if autostart:
        html = html.replace('<!-- KISS_AUTOSTART_META -->',
                            '<meta name="kiss-autostart" content="%s">' % autostart)
    open(page, 'w').write(html)
print('  inlined %d streams into %s%s%s' % (len(data['streams']), ', '.join(pages),
      ', beacon -> ' + beacon if beacon else '',
      ', autostart -> ' + autostart if autostart else ''))
PY

    for extra in "$@"; do
        cp "$extra" "$out/" || return 1
    done
    echo -e "${DIM}  $(ls -1 "$out" | wc -l | tr -d ' ') files, $(du -sh "$out" | cut -f1)${NC}"
    if [ -z "${KISS_BEACON:-}" ]; then
        echo -e "${DIM}  no beacon. On a retail TV there is no console — build with${NC}"
        echo -e "${DIM}  KISS_BEACON=http://$(lan_ip):$COLLECT_PORT/ to see anything at all.${NC}"
    fi
}

banner() {
    echo -e "${GREEN}"
    echo "================================================================"
    printf '  %s\n' "$@"
    echo "================================================================"
    echo -e "${NC}"
}

serve_bg() {
    local dir="$1" ip; ip=$(lan_ip)
    if lsof -ti "tcp:$PORT" >/dev/null 2>&1; then
        # stderr, not stdout. Callers capture this function's stdout AS THE
        # URL, so a chatty line here ends up concatenated into it -- which
        # produced a two-line $url, an `am start` that could not parse it,
        # and an error that read as a dead television. Only on the second
        # run, because the first run has the port free.
        echo -e "${YELLOW}Port $PORT already in use — reusing whatever is there.${NC}" >&2
    else
        ( cd "$dir" && exec python3 -m http.server "$PORT" --bind 0.0.0.0 ) \
            >"$BUILD/serve.log" 2>&1 &
        echo $! > "$BUILD/serve.pid"
        sleep 1
    fi
    echo "http://$ip:$PORT/"
}

# ---------------------------------------------------------------------------
# Find the Samsung and connect to it.
#
# The set does not keep its address: .170, then .209, then .210 inside a day.
# A remembered IP is the least reliable way to reach it, and "failed to
# connect to remote target" reads as a television that is switched off.
# Developer Mode also lapses after about 50 hours, which is the other reason
# this fails.
#
# Scanning the subnet for 26101 takes about a second and is unambiguous:
# nothing else answers on it. KISS_TIZEN_HOST skips the scan.
tizen_connect() {
    local sdb; sdb=$(command -v sdb || echo "$HOME/tizen-studio/tools/sdb")
    [ -x "$sdb" ] || { echo -e "${RED}sdb not found.${NC}"; return 1; }

    if "$sdb" devices 2>/dev/null | grep -qE "device[[:space:]]+[A-Za-z0-9]"; then
        return 0                      # already attached
    fi

    local host="${KISS_TIZEN_HOST:-}"
    if [ -z "$host" ]; then
        echo -e "${YELLOW}No Tizen device attached. Scanning the LAN for port 26101...${NC}"
        mkdir -p "$BUILD"
        rm -f "$BUILD/.tizen-scan"
        local base i
        base=$(lan_ip | cut -d. -f1-3)
        for i in $(seq 1 254); do
            ( timeout 1 bash -c "echo >/dev/tcp/$base.$i/26101" 2>/dev/null \
              && echo "$base.$i" >> "$BUILD/.tizen-scan" ) &
        done
        wait
        host=$(head -1 "$BUILD/.tizen-scan" 2>/dev/null)
        rm -f "$BUILD/.tizen-scan"
    fi

    [ -n "$host" ] || {
        echo -e "${RED}No television answering on 26101.${NC}"
        echo "  The set is off, on another network, or Developer Mode has lapsed."
        echo "  On the TV: Apps, then 1 2 3 4 5, Developer mode On,"
        echo "  Host PC IP $(lan_ip), then restart the set."
        return 1
    }

    echo -e "${DIM}  found a television at ${host}${NC}"
    "$sdb" connect "$host" >/dev/null 2>&1
    "$sdb" devices 2>/dev/null | grep -qE "device[[:space:]]+[A-Za-z0-9]" || {
        echo -e "${RED}Found $host but sdb would not attach to it.${NC}"
        echo "  Usually Developer Mode needs re-enabling, or this machine's"
        echo "  address is not the one in the TV's Host PC IP box ($(lan_ip))."
        return 1
    }
    return 0
}

build_tizen() {
    command -v tizen >/dev/null 2>&1 || {
        echo -e "${RED}The 'tizen' CLI is not on PATH.${NC}"
        echo "  Install Tizen Studio with the TV extension, then add"
        echo "  ~/tizen-studio/tools/ide/bin and ~/tizen-studio/tools to PATH."
        return 1
    }

    # Before staging, so a television that is off says so in a second rather
    # than after a package build.
    $RUN && { tizen_connect || return 1; }

    local out="$BUILD/tizen"
    # 512x423 is the shape Samsung draws an app icon in; a square one gets
    # letterboxed into it.
    stage "$out" "$PLAT/tizen/config.xml" "$PLAT/tizen/icon-512x423.png" || return 1

    # KISS_START, as on vega. Only the PAGE goes in config.xml: Tizen strips
    # a fragment and a query off <content src>, so what to do on that page
    # travels as the kiss-autostart meta stage() writes instead.
    #   KISS_START='index.html?report' ./build.sh tizen run
    if [ -n "${KISS_START:-}" ]; then
        local page="${KISS_START%%[#?]*}"
        sed -i '' "s|<content src=\"[^\"]*\"|<content src=\"$page\"|" \
            "$out/config.xml" || return 1
        grep -q "content src=\"$page\"" "$out/config.xml" || {
            echo -e "${RED}Could not set the Tizen landing page.${NC}"; return 1; }
        echo -e "${DIM}  opening on ${page}${NC}"
    fi

    echo -e "${YELLOW}Packaging .wgt...${NC}"
    # Signing needs a 'devportal' security profile holding an author.p12.
    # Tizen refuses to install an unsigned package, and the CLI prompts for
    # the author and distributor passwords separately on a fresh install.
    # KISS_TIZEN_AUTHOR_PW keeps the password out of this file.
    local author_pw="${KISS_TIZEN_AUTHOR_PW:-}"
    if [ -n "$author_pw" ] && command -v expect >/dev/null 2>&1; then
        expect -c '
spawn tizen package -t wgt -s devportal -- '"$out"'
expect {
    "Author password:" { send "'"$author_pw"'\r"; exp_continue }
    "Distributor1 password:" { send "tizenpkcs12passfordsigner\r"; exp_continue } # not-a-secret: Tizen ships this exact distributor-certificate password in every SDK install and publishes it; it is a fixed constant of the tooling, identical for every developer, and protects nothing belonging to anybody here. The AUTHOR password next to it is the real credential and lives in KISS_TIZEN_AUTHOR_PW.
    "password:" { send "'"$author_pw"'\r"; exp_continue }
    "Yes: (Y), No: (N)" { send "N\r"; exp_continue }
    eof
}' || return 1
    else
        [ -z "$author_pw" ] && echo -e "${DIM}  KISS_TIZEN_AUTHOR_PW not set; the CLI will prompt.${NC}"
        tizen package -t wgt -s devportal -- "$out" || return 1
    fi

    local wgt
    wgt=$(ls "$out"/*.wgt 2>/dev/null | head -1)
    [ -n "$wgt" ] || { echo -e "${RED}No .wgt produced. Usually a missing or expired 'devportal' profile.${NC}"; return 1; }
    banner "Samsung Tizen .wgt" "$wgt"

    $RUN || return 0

    local sdb_bin target
    sdb_bin=$(command -v sdb 2>/dev/null || true)
    [ -n "$sdb_bin" ] || sdb_bin="$HOME/tizen-studio/tools/sdb"
    [ -x "$sdb_bin" ] || sdb_bin="$HOME/.tizen-extension-platform/server/sdktools/data/tools/sdb"

    # The television takes a DHCP address and changes it, and sdb forgets it
    # on every sleep. KISS_TIZEN_HOST reconnects without hunting for the
    # address again; it is not committed, because it is a house address.
    if [ -n "${KISS_TIZEN_HOST:-}" ] && [ -x "$sdb_bin" ]; then
        echo -e "${DIM}  sdb connect ${KISS_TIZEN_HOST}:26101${NC}"
        "$sdb_bin" connect "${KISS_TIZEN_HOST}:26101" >/dev/null 2>&1
    fi

    # `tizen install` wants the MODEL name, not the address. sdb prints the
    # address first and the model last, so take the last field. Filtering on
    # 'device' followed by whitespace skips both the "List of devices
    # attached" header and the "* Server has started successfully *" line
    # that sdb emits when it starts its daemon.
    target="${DEV_TARGET:-${KISS_TIZEN_TARGET:-}}"
    if [ -z "$target" ] && [ -x "$sdb_bin" ]; then
        target=$("$sdb_bin" devices 2>/dev/null | awk '/device[ \t]/ {print $NF}' | head -1)
    fi
    if [ -z "$target" ]; then
        echo -e "${RED}No Tizen device connected.${NC}"
        echo "  KISS_TIZEN_HOST=192.0.2.20 ./build.sh tizen run"
        echo "  or: $sdb_bin connect <tv-ip>:26101"
        echo ""
        echo "  The TV also needs this machine's IP in its Developer Mode dialog"
        echo "  (Apps, then 1 2 3 4 5 on the remote), and a full power cycle —"
        echo "  a soft restart does not take."
        return 1
    fi
    echo -e "${YELLOW}Target: $target${NC}"

    tizen uninstall -p "$TIZEN_APP_ID" -t "$target" 2>/dev/null
    tizen install -n "$wgt" -t "$target" || {
        echo -e "${RED}Install failed.${NC}"
        echo "  install failed[118] means one of two things, both silent:"
        echo "    - the package id is not exactly ten characters, or"
        echo "    - it was signed with something other than the devportal profile."
        return 1
    }
    tizen run -p "$TIZEN_APP_ID" -t "$target" || return 1

    # Deliberately not suggesting dlog. On a retail set `sdb shell` answers
    # `closed` and there is no dlog to read, so the beacon is the only output.
    if [ -n "${KISS_BEACON:-}" ]; then
        echo -e "${GREEN}Launched. The set is reporting to ${KISS_BEACON}${NC}"
    else
        echo -e "${YELLOW}Launched — but with no beacon, a retail set has no console${NC}"
        echo "  and will tell you nothing. If the screen is blank or wrong:"
        echo "    ./build.sh collect                               # in another terminal"
        echo "    KISS_BEACON=http://$(lan_ip):$COLLECT_PORT/ ./build.sh tizen run"
    fi
}

build_lg() {
    ares_env command -v ares-package >/dev/null 2>&1 || {
        echo -e "${RED}The webOS CLI is not available.${NC}"
        echo "  npm i -g @webosose/ares-cli      (and Node 20: nvm install 20.20.1)"
        return 1
    }

    local out="$BUILD/lg"
    stage "$out" "$PLAT/lg/appinfo.json" "$PLAT/lg/icon.png" "$PLAT/lg/largeIcon.png" || return 1

    # KISS_START, as on tizen and vega. Only the page: what to do on it rides
    # in the kiss-autostart meta stage() writes.
    #   KISS_START='player.html?play=otnet-demo' ./build.sh lg run
    if [ -n "${KISS_START:-}" ]; then
        local page="${KISS_START%%[#?]*}"
        sed -i '' "s|\"main\": *\"[^\"]*\"|\"main\": \"$page\"|" \
            "$out/appinfo.json" || return 1
        grep -q "\"main\": \"$page\"" "$out/appinfo.json" || {
            echo -e "${RED}Could not set the webOS landing page.${NC}"; return 1; }
        echo -e "${DIM}  opening on ${page}${NC}"
    fi

    echo -e "${YELLOW}Packaging .ipk...${NC}"
    ares_env ares-package "$out" -o "$out" --no-minify || return 1

    local ipk
    ipk=$(ls "$out"/*.ipk 2>/dev/null | head -1)
    [ -n "$ipk" ] || { echo -e "${RED}No .ipk produced.${NC}"; return 1; }
    banner "LG webOS .ipk" "$ipk"

    $RUN || return 0

    # Resolve the registered device name.
    #
    # `ares-setup-device -F` emits JSON, not the table its name suggests, and
    # it interleaves `[Info]` log lines with it — so neither a plain awk on
    # columns nor a strict json.loads is safe. Pull every "name" with a regex
    # over the raw text, which survives both, and drop the built-in emulator
    # entries. (An earlier awk took the leading `{` as the device name, which
    # then failed as `No matched device <name>` and looked like a TV problem.)
    # Let ares choose the device.
    #
    # It already has the concept of a default device, set by ares-setup-device,
    # and resolving it here instead was a mistake: stale registrations
    # accumulate (old addresses, CI fixtures named things like `e2e_tv`), and
    # picking the first one silently installs nowhere and reports a connection
    # timeout that reads like a dead television. Audibase passes no device at
    # all on this same machine and ares resolves it correctly every time.
    #
    # So: pass -d only when the caller actually named one.
    local dev="${DEV_TARGET:-${KISS_WEBOS_DEVICE:-}}"
    local dflag=()
    if [ -n "$dev" ]; then
        dflag=(-d "$dev")
        echo -e "${YELLOW}Device: $dev${NC}"
    else
        echo -e "${DIM}Installing on the default webOS device (ares-setup-device sets it;${NC}"
        echo -e "${DIM}--target=<name> or KISS_WEBOS_DEVICE overrides it).${NC}"
    fi

    ares_env ares-install "${dflag[@]}" --remove "$LG_APP_ID" 2>/dev/null
    ares_env ares-install "${dflag[@]}" "$ipk" || {
        # Deliberately not naming one cause. The ares error above is the
        # evidence; these are the candidates, cheapest to check first.
        echo -e "${RED}Install failed. Read the ares error above — then, in order:${NC}"
        echo "  - 'No matched device': that name is not registered. ares-setup-device -F"
        echo "  - Connection timed out: the registration points at an address the TV"
        echo "    no longer has, or you are on a stale entry. Try --target=<name> with"
        echo "    the one you actually use, or re-run ares-setup-device."
        echo "  - Reachable but refused: Developer Mode has lapsed (~50 hours)."
        echo "    Reopen the Developer Mode app on the TV and extend it."
        return 1
    }
    ares_env ares-launch "${dflag[@]}" "$LG_APP_ID" || return 1

    echo -e "${GREEN}Launched.${NC}"
    # Unlike Tizen, the LG gives a real debugger — reach for it before the beacon.
    echo "  Logs:      ares-log -f"
    echo "  Debugger:  ares-inspect ${dev:+-d $dev} --app $LG_APP_ID"
    echo "             (prints a URL — open it in Chrome for console, network"
    echo "              and the video element, against the TV's Chromium)"
    if [ -n "${KISS_BEACON:-}" ]; then
        echo "  Beacon:    ${KISS_BEACON}"
    fi
}

# The UDID of a paired PHYSICAL device of one kind. Both an Apple TV and an
# iPhone can be paired at once, and the old detector took the first non-Mac,
# non-simulator row -- which picked whichever happened to be listed first and
# was silently a coin toss once a phone was paired. devicectl names the model
# and says physical or simulated, so ask for the one that is wanted.
apple_device_id() {
    local pattern
    case "$1" in
        tv)  pattern="Apple TV" ;;
        ios) pattern="iPhone|iPad" ;;
        *)   return 1 ;;
    esac
    xcrun devicectl list devices 2>/dev/null \
        | grep -E "physical" | grep -E "$pattern" \
        | sed -E 's/.*[[:space:]]([0-9A-Fa-f][0-9A-Fa-f-]{7,})[[:space:]]*\(UDID\).*/\1/' \
        | head -1
}

# tvOS and iOS are one source tree and one Xcode project with two targets.
# Everything below is identical for both bar the scheme, the bundle id and
# which device to look for.
build_apple() {
    local kind="${1:-tv}" scheme bundle label
    case "$kind" in
        tv)  scheme="KissProbeTV";  bundle="com.kissplayer.probe.tv";  label="Apple TV" ;;
        ios) scheme="KissProbeiOS"; bundle="com.kissplayer.probe.ios"; label="iPhone / iPad" ;;
    esac

    command -v xcodegen >/dev/null 2>&1 || {
        echo -e "${RED}xcodegen is not on PATH.${NC}"
        echo "  brew install xcodegen"
        return 1
    }

    local out="$PLAT/apple"

    # The catalogue is copied in rather than duplicated, so the Apple probe
    # and the web harness always test the same list. Same reason the web
    # stage inlines it.
    cp "$PLAT/streams.json" "$out/Shared/Resources/streams.json" || return 1
    cp "$PLAT/demo-items.json" "$out/Shared/Resources/demo-items.json" || return 1
    echo -e "${DIM}  copied streams.json + demo-items.json into the app bundle${NC}"

    # The OTNet key, if this machine has one. Gitignored on both sides, and
    # the app reads it with a nil fallback, so its absence is normal: the
    # demo just shows the clear items.
    if [ -f "$out/local-config.json" ]; then
        cp "$out/local-config.json" "$out/Shared/Resources/local-config.json"
        echo -e "${DIM}  included local-config.json (gitignored, not committed)${NC}"
    else
        rm -f "$out/Shared/Resources/local-config.json"
        echo -e "${DIM}  no local-config.json: OTNet items will be unavailable${NC}"
    fi

    # The Apple Team ID comes from the gitignored local config, never from
    # the tracked project.yml: it is one maintainer's account, and this repo
    # is open source. KISS_APPLE_TEAM in the environment overrides it.
    if [ -z "${KISS_APPLE_TEAM:-}" ] && [ -f "$out/local-config.json" ]; then
        KISS_APPLE_TEAM=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1])).get('appleTeam') or '')" \
                          "$out/local-config.json" 2>/dev/null)
    fi
    export KISS_APPLE_TEAM
    if [ -z "${KISS_APPLE_TEAM:-}" ]; then
        echo -e "${YELLOW}No Apple Team ID.${NC} Signing will fail."
        echo "  Put \"appleTeam\": \"<your team id>\" in platforms/apple/local-config.json,"
        echo "  or export KISS_APPLE_TEAM. Xcode > Settings > Accounts shows it."
    fi

    echo -e "${YELLOW}Generating Xcode project...${NC}"
    ( cd "$out" && xcodegen generate --quiet ) || return 1

    # Resolve the destination. With no --target, build for whatever single
    # device is connected; the simulator is not useful here because the
    # questions are about real hardware decoding.
    local dest="${DEV_TARGET:-${KISS_APPLETV_ID:-}}"
    [ -n "$dest" ] || dest=$(apple_device_id "$kind")
    if [ -z "$dest" ]; then
        echo -e "${RED}No paired $label found.${NC}"
        echo "  Pair one in Xcode (Window > Devices and Simulators), then:"
        echo "    ./build.sh ${kind/tv/appletv} run --target=<device-id>"
        echo "  A sleeping device may still be reachable, so pass the id"
        echo "  explicitly if you believe it is there."
        return 1
    fi
    echo -e "${YELLOW}Device: $dest${NC}"

    $RUN || {
        ( cd "$out" && xcodebuild -project KissProbe.xcodeproj -scheme "$scheme" \
            -destination "id=$dest" -derivedDataPath build -allowProvisioningUpdates \
            build ) >/dev/null || return 1
        banner "$label probe built" "$out/build"
        return 0
    }

    echo -e "${YELLOW}Building and installing...${NC}"
    ( cd "$out" && KISS_BEACON="${KISS_BEACON:-}" xcodebuild \
        -project KissProbe.xcodeproj -scheme "$scheme" \
        -destination "id=$dest" -derivedDataPath build \
        -allowProvisioningUpdates build ) | tail -5 || return 1

    local app
    app=$(find "$out/build/Build/Products" -name "$scheme.app" -maxdepth 3 2>/dev/null | head -1)
    [ -n "$app" ] || { echo -e "${RED}No .app produced.${NC}"; return 1; }

    # Say whether client-side ads are actually IN this binary.
    #
    # NOT by looking for the framework. A bundle can embed
    # GoogleInteractiveMediaAds.framework while the Swift that uses it was
    # compiled as though it were absent, and that really happens: `#if
    # canImport(X)` is resolved per source file at compile time, and ADDING A
    # PACKAGE DOES NOT DIRTY THE FILES THAT TEST FOR IT. Xcode reuses their
    # object files, so you get a binary that links the SDK and behaves as if
    # it has none. Measured 2026-12-14; it cost an evening, because every
    # other signal - project.yml, the .xcodeproj, otool, the embedded
    # framework - said ads were present.
    #
    # So ask the compiled code which branch it took. The no-SDK path carries a
    # string the IMA path does not, and its presence is proof the ad code was
    # compiled OUT. contracts/client-side-ads.
    local adless="no IMA SDK in this build"
    if strings "$app"/*.dylib "$app/$scheme" 2>/dev/null | grep -q "$adless"; then
        echo -e "${RED}  NO IMA in this build: client-side titles will play without ads.${NC}"
        if [ -d "$app/Frameworks/GoogleInteractiveMediaAds.framework" ]; then
            echo "  The SDK IS linked, so this is stale incremental compilation,"
            echo "  not a missing package. Objects compiled before the package"
            echo "  existed were reused. Clear them and build again:"
            echo "    rm -rf $out/build/Build"
        else
            echo "  The target links no IMA package. Check the dependencies: block"
            echo "  for $scheme in $out/project.yml, and build through this script"
            echo "  so xcodegen regenerates the project - opening the .xcodeproj"
            echo "  in Xcode and pressing Run does not."
        fi
    else
        echo -e "${GREEN}  IMA compiled in: client-side ads are live in this build${NC}"
    fi

    # Keep devicectl's own words. The guess below ("may be asleep") happens
    # to be right for the commonest failure, and being right by luck is not
    # the same as reporting: an install that fails for any other reason was
    # being shown the same sentence with the real cause thrown away.
    local dcl="$BUILD/devicectl.log"
    mkdir -p "$BUILD"
    if ! xcrun devicectl device install app --device "$dest" "$app" >"$dcl" 2>&1; then
        echo -e "${RED}Install failed.${NC}"
        sed 's/^/  /' "$dcl" | tail -12
        return 1
    fi
    if ! xcrun devicectl device process launch --device "$dest" "$bundle" >"$dcl" 2>&1; then
        echo -e "${RED}Launch failed.${NC}"
        if grep -q "System is asleep" "$dcl"; then
            # tvOS refuses a foreground launch while asleep, and there is no
            # way to wake it from here: no devicectl verb, and Wake on LAN is
            # not it. Somebody has to press the remote.
            echo "  The Apple TV is asleep, and tvOS forbids a foreground launch"
            echo "  while it is. Nothing here can wake it - press a key on the"
            echo "  Siri remote, then run this again. The app is already installed."
        else
            sed 's/^/  /' "$dcl" | tail -12
        fi
        return 1
    fi
    echo -e "${GREEN}Launched on the $label.${NC}"

    if [ -n "${KISS_BEACON:-}" ]; then
        echo "  Beacon:  ${KISS_BEACON}"
    else
        echo -e "${YELLOW}  No beacon: the probe will run but has nowhere to post.${NC}"
        echo "    ./build.sh collect"
        echo "    KISS_BEACON=http://$(lan_ip):$COLLECT_PORT/ ./build.sh appletv run"
    fi
}

run_conformance() {
    echo -e "${GREEN}Contract conformance${NC}"
    echo -e "${DIM}contracts/thumbnail-scrubbing: the stitched-to-source conversion.${NC}"
    echo -e "${DIM}Pure arithmetic, so it can be checked rather than trusted.${NC}"
    echo
    command -v node >/dev/null 2>&1 || {
        echo -e "${RED}node is not on PATH; cannot run the reference implementation.${NC}"
        return 1
    }
    CASES="$BASE_DIR/contracts/thumbnail-scrubbing/cases.json" \
    IMPL="$BASE_DIR/src/web/timebase.js" node - <<'NODE'
const fs = require('fs');
const cases = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
let failed = 0, ran = 0;

for (const group of cases.cases) {
  let groupBad = 0;
  for (let probe of group.probes) {
    ran++;
    const got = impl.stitchedToSource(probe.stitched, group.breaks);
    const want = probe.expect;
    let ok = (got === null && want === null) ||
             (got !== null && want !== null && Math.abs(got - want) < 1e-6);

    // Round trip, which is what gates the OTHER direction. Outside a break
    // the two conversions are inverses, so every probe that has a source
    // answer also checks sourceToStitched without needing its own fixture.
    // Chapter marks depend on that direction and nothing else tested it.
    if (ok && want !== null && typeof impl.sourceToStitched === 'function') {
      const back = impl.sourceToStitched(want, group.breaks);
      if (back === null || Math.abs(back - probe.stitched) > 1e-6) {
        ok = false;
        probe = Object.assign({}, probe, {
          why: `round trip: source ${want} -> stitched ${back}, expected ${probe.stitched}`
        });
      }
    }
    if (!ok) {
      if (!groupBad) console.log(`  ${R}FAIL${N} ${group.name}`);
      groupBad++; failed++;
      console.log(`       stitched ${probe.stitched} -> got ${got}, want ${want}` +
                  (probe.why ? `  ${D}(${probe.why})${N}` : ''));
    }
  }
  if (!groupBad) console.log(`  ${G}ok  ${N} ${group.name}  ${D}${group.probes.length} probe(s)${N}`);
}

console.log();
if (failed) {
  console.log(`${R}${failed} of ${ran} probe(s) failed.${N}`);
  process.exit(1);
}
console.log(`${G}All ${ran} probe(s) pass.${N}`);
console.log(`${D}A port in another language must reproduce these case for case.${N}`);
NODE

    echo
    echo -e "${DIM}contracts/playback-negotiation: DRM init-data identity.${NC}"
    echo -e "${DIM}Two blobs asking for the same key are one licence session.${NC}"
    echo
    # The same cases against the Java port, because a port nobody checks is
    # how sourceToStitched went missing from the Swift one. Skipped rather
    # than failed where there is no JDK: not every machine that runs the
    # web gates has Android tooling.
    local jdk="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    [ -d "$jdk" ] || jdk="${JAVA_HOME:-}"
    echo
    echo -e "${DIM}contracts/thumbnail-scrubbing: the same cases, Java port.${NC}"
    if [ -n "$jdk" ] && [ -x "$jdk/bin/javac" ]; then
        local jout="$BUILD/timebase-java"
        mkdir -p "$jout"
        if "$jdk/bin/javac" -d "$jout" \
                "$BASE_DIR/src/exoplayer/com/kissplayer/player/TimeBase.java" \
                "$BASE_DIR/contracts/thumbnail-scrubbing/TimeBaseCases.java" 2>/dev/null; then
            "$jdk/bin/java" -cp "$jout" TimeBaseCases \
                "$BASE_DIR/contracts/thumbnail-scrubbing/cases.json" || return 1
        else
            echo -e "${RED}  the Java port does not compile.${NC}"
            return 1
        fi
    else
        echo -e "${YELLOW}  no JDK; the Java port is unchecked on this machine.${NC}"
    fi

    # The ad badge's WORDING, which four clients draw and which drifted
    # before anybody noticed. Same shape of gate as the time base above: the
    # cases are data, the JavaScript is the reference, and the Java port is
    # checked rather than trusted.
    echo
    echo -e "${DIM}contracts/demo-layout: the ad badge's wording.${NC}"
    CASES="$BASE_DIR/contracts/demo-layout/badge-cases.json" \
    IMPL="$BASE_DIR/src/web/adbadge.js" node - <<'NODE' || return 1
const fs = require('fs');
const cases = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8')).cases;
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', N = '\x1b[0m';
let failed = 0;
for (const c of cases) {
  const got = impl.label(c.state);
  if (got !== c.expect) {
    failed++;
    console.log(`  ${R}FAIL${N} ${c.name}`);
    console.log(`       got  ${got}`);
    console.log(`       want ${c.expect}`);
  }
}
if (failed) {
  console.log(`${R}${failed} of ${cases.length} case(s) failed.${N}`);
  process.exit(1);
}
console.log(`  ${G}ok  ${N}the JavaScript reference, ${cases.length} case(s)`);
NODE

    if [ -n "$jdk" ] && [ -x "$jdk/bin/javac" ]; then
        local bout="$BUILD/badge-java"
        mkdir -p "$bout"
        if "$jdk/bin/javac" -encoding UTF-8 -d "$bout" \
                "$BASE_DIR/src/exoplayer/com/kissplayer/player/AdBadge.java" \
                "$BASE_DIR/contracts/demo-layout/AdBadgeCases.java" 2>/dev/null; then
            "$jdk/bin/java" -Dfile.encoding=UTF-8 -cp "$bout" AdBadgeCases \
                "$BASE_DIR/contracts/demo-layout/badge-cases.json" || return 1
        else
            echo -e "${RED}  the Java badge port does not compile.${NC}"
            return 1
        fi
    else
        echo -e "${YELLOW}  no JDK; the Java badge port is unchecked on this machine.${NC}"
    fi

    CASES="$BASE_DIR/contracts/playback-negotiation/key-identity-cases.json" \
    IMPL="$BASE_DIR/src/web/drm-min.js" node - <<'NODE'
const fs = require('fs');
const cases = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
let failed = 0, ran = 0;

/* Synthetic key ids. Labels in the case file expand to these, so no real key
   id is ever written down - and nothing below prints one either: a failure
   reports only "same"/"different", never an identity. See the case file. */
function kidBytes(label) {
  const seed = label.charCodeAt(0);
  return Array.from({ length: 16 }, (_, i) => (seed * 7 + i * 31) & 0xff);
}

const WIDEVINE = 'edef8ba979d64acea3c827dcd51d21ed'
  .match(/../g).map(h => parseInt(h, 16));

function psshBox(spec) {
  const version = spec.version | 0;
  const kids = (spec.kids || []).map(kidBytes);
  const pad = spec.pad | 0;
  let payload = [];
  if (version >= 1) {
    payload = payload.concat([0, 0, 0, kids.length]);
    for (const k of kids) payload = payload.concat(k);
    payload = payload.concat(new Array(pad).fill(7));
  } else {
    /* Widevine v0 keeps key ids in protobuf field 2, wire type 2, len 16. */
    let data = [];
    for (const k of kids) data = data.concat([0x12, 0x10], k);
    data = data.concat(new Array(pad).fill(7));
    payload = [0, 0, 0, data.length].concat(data);
  }
  const size = 12 + 16 + payload.length;
  const head = [(size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff,
                0x70, 0x73, 0x73, 0x68, version, 0, 0, 0];
  return head.concat(WIDEVINE, payload);
}

/* A box that is not a pssh, to exercise the byte fallback. */
function rawBox(spec) {
  const tag = (spec.raw || 'moov').split('').map(c => c.charCodeAt(0));
  const body = new Array(spec.pad | 0).fill(3);
  const size = 8 + body.length;
  return [(size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff]
    .concat(tag, body);
}

function build(list) {
  let bytes = [];
  for (const spec of list) bytes = bytes.concat(spec.raw ? rawBox(spec) : psshBox(spec));
  return new Uint8Array(bytes).buffer;
}

for (const c of cases.cases) {
  ran++;
  const same = impl.fingerprint(build(c.a)) === impl.fingerprint(build(c.b));
  const want = c.expect === 'same';
  if (same === want) {
    console.log(`  ${G}ok  ${N} ${c.name}`);
  } else {
    failed++;
    console.log(`  ${R}FAIL${N} ${c.name}`);
    console.log(`       got ${same ? 'same' : 'different'}, want ${c.expect}` +
                (c.why ? `  ${D}(${c.why})${N}` : ''));
  }
}

console.log();
if (failed) {
  console.log(`${R}${failed} of ${ran} case(s) failed.${N}`);
  process.exit(1);
}
console.log(`${G}All ${ran} identity case(s) pass.${N}`);
NODE
}

# ONE catalogue, and a check that it stayed one.
#
# platforms/demo-items.json is the single list every client watches, and
# every client gets it the same way: this script copies it in at build time.
# The copies are untracked build output and must never be edited - an edit
# there is silently thrown away by the next build, or silently kept on one
# machine while the other three clients move on, which is exactly what "they
# are not aligned" looks like from the outside.
#
# So the copies are checked rather than trusted. A client is only as aligned
# as its last build, and this says which one is stale.
check_catalogue() {
    local src drift=0 built=0
    echo -e "${YELLOW}The demo catalogue, and who is reading it${NC}"
    echo ""
    for src in demo-items.json streams.json; do
        local copy
        for copy in "$PLAT/apple/Shared/Resources/$src" \
                    "$PLAT/exoplayer/app/src/main/assets/$src" \
                    "$PLAT/build/roku/$src"; do
            [ -e "$copy" ] || continue
            built=$((built + 1))
            local where="${copy#$BASE_DIR/}"
            if diff -q "$PLAT/$src" "$copy" >/dev/null 2>&1; then
                echo -e "  ${GREEN}same${NC}  $where"
            else
                echo -e "  ${RED}DRIFT${NC} $where"
                diff "$PLAT/$src" "$copy" | head -8 | sed 's/^/        /'
                drift=$((drift + 1))
            fi
        done
    done
    echo ""
    if [ "$built" -eq 0 ]; then
        echo -e "${DIM}  Nothing staged yet. Build a client and run this again.${NC}"
        return 0
    fi
    if [ "$drift" -gt 0 ]; then
        echo -e "${RED}$drift staged copy(s) differ from platforms/demo-items.json.${NC}"
        echo "  The source is platforms/. Edit it there and rebuild that client;"
        echo "  never edit the copy, which is build output."
        return 1
    fi
    echo -e "${GREEN}One catalogue, $built staged copy(s), all identical.${NC}"
}

check_parity() {
    echo -e "${GREEN}Client parity${NC}"
    echo -e "${DIM}contracts/client-parity/SKILL.md: every capability is either${NC}"
    echo -e "${DIM}implemented or explicitly recorded as impossible, with a reason.${NC}"
    echo
    PARITY="$BASE_DIR/contracts/client-parity/parity.json" python3 - <<'PYP'
import json, os, sys

doc = json.load(open(os.environ['PARITY']))
caps = doc['capabilities']
clients = doc['clients']
G, R, Y, D, N = '\033[0;32m', '\033[0;31m', '\033[1;33m', '\033[2m', '\033[0m'
missing = 0

for name, client in clients.items():
    done = set(client.get('implements', []))
    cannot = client.get('cannot', {}) or {}
    gaps = [c for c in caps if c not in done and c not in cannot]
    unknown = [c for c in list(done) + list(cannot) if c not in caps]

    print(f'{name}  {D}{client.get("language","?")}, {client.get("path","?")}{N}')
    print(f'  implements {len(done)}/{len(caps)}')
    for c, why in cannot.items():
        print(f'  {Y}cannot{N} {c}')
        print(f'         {D}{why}{N}')
    for c in gaps:
        missing += 1
        print(f'  {R}MISSING{N} {c}  {D}{caps[c]}{N}')
        print(f'         {D}implement it, or record why this client cannot{N}')
    for c in unknown:
        missing += 1
        print(f'  {R}UNKNOWN{N} {c}  {D}not in the capabilities list{N}')
    print()

if missing:
    print(f'{R}{missing} capability gap(s). Add to implements, or to cannot with a reason.{N}')
    sys.exit(1)
print(f'{G}Parity holds across {len(clients)} client(s), {len(caps)} capabilities.{N}')
PYP
}

check_api_shape() {
    echo -e "${GREEN}Player API shape${NC}"
    echo -e "${DIM}contracts/player-api/SKILL.md: the app says WHAT it is playing,${NC}"
    echo -e "${DIM}the player decides HOW. Every rule is either conformed to, or${NC}"
    echo -e "${DIM}recorded as not yet, with a reason.${NC}"
    echo
    APISPEC="$BASE_DIR/contracts/player-api/api.json" BASE="$BASE_DIR" python3 - <<'PYA'
import json, os, sys

doc = json.load(open(os.environ['APISPEC']))
base = os.environ['BASE']
rules = doc['rules']
clients = doc['clients']
G, R, Y, D, N = '\033[0;32m', '\033[0;31m', '\033[1;33m', '\033[2m', '\033[0m'
failures = 0

for name, c in clients.items():
    conforms = list(c.get('conforms', []))
    notyet = c.get('notYet', {}) or {}
    surface = c.get('surface', '')
    path = os.path.join(base, surface)

    print(f'{name}  {D}{c.get("language","?")}, {surface}{N}')

    try:
        src = open(path, encoding='utf-8', errors='replace').read()
    except OSError:
        failures += 1
        print(f'  {R}MISSING{N} surface file {surface} does not exist')
        print()
        continue

    # A rule must be answered exactly once, either way. Silence is the gap
    # this gate exists to catch, and claiming both ways is a spec bug.
    for rule in rules:
        if rule in conforms and rule in notyet:
            failures += 1
            print(f'  {R}BOTH{N} {rule} is listed as conformed AND not yet')
        elif rule not in conforms and rule not in notyet:
            failures += 1
            print(f'  {R}UNANSWERED{N} {rule}  {D}{rules[rule]}{N}')
            print(f'         {D}conform to it, or record why not yet{N}')

    for rule in list(conforms) + list(notyet):
        if rule not in rules:
            failures += 1
            print(f'  {R}UNKNOWN{N} {rule}  {D}not a rule in this contract{N}')

    # Evidence for a conformance claim: tokens that must appear, and tokens
    # that must not. This is what catches a removed parameter growing back.
    requires = c.get('requires', {}) or {}
    forbids = c.get('forbids', {}) or {}
    for rule in conforms:
        for token in requires.get(rule, []):
            if token not in src:
                failures += 1
                print(f'  {R}CLAIM FAILS{N} {rule}: {surface} does not contain {token!r}')
        for token in forbids.get(rule, []):
            if token in src:
                failures += 1
                print(f'  {R}REGRESSION{N} {rule}: {surface} contains {token!r}, '
                      f'which this rule forbids')

    # Evidence attached to a rule nobody is claiming proves nothing, and
    # silently stops being checked. Say so rather than ignoring it.
    for rule in set(list(requires) + list(forbids)) - set(conforms):
        failures += 1
        print(f'  {R}UNCHECKED{N} {rule}: evidence is recorded but the rule is '
              f'not claimed, so nothing enforces it')

    for rule in conforms:
        if rule in rules:
            print(f'  {G}conforms{N} {rule}')
    for rule, why in notyet.items():
        if rule in rules:
            print(f'  {Y}not yet{N}  {rule}')
            print(f'           {D}{why}{N}')
    print()

if failures:
    print(f'{R}{failures} API shape failure(s).{N}')
    sys.exit(1)

total = len(clients) * len(rules)
met = sum(len([r for r in c.get('conforms', []) if r in rules]) for c in clients.values())
print(f'{G}API shape answered for {len(clients)} client(s), {len(rules)} rules.{N}')
print(f'{D}{met}/{total} conformed; the rest are recorded as not yet, with reasons.{N}')
PYA
}

check_scheduler() {
    echo -e "${GREEN}Scheduler conformance${NC}"
    echo -e "${DIM}contracts/scheduler: one loop, one question - of the streams that${NC}"
    echo -e "${DIM}need data, which is furthest from its buffer target.${NC}"
    echo
    command -v node >/dev/null 2>&1 || {
        echo -e "${RED}node is not on PATH; cannot run the reference implementation.${NC}"
        return 1
    }
    CASES="$BASE_DIR/contracts/scheduler/cases.json" \
    IMPL="$BASE_DIR/src/web/scheduler.js" node - <<'NODE'
const fs = require('fs');
const doc = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
let failed = 0;

for (const c of doc.cases) {
  // Order must not decide the answer: a total comparison means the same
  // numbers give the same stream however the array arrived. Every case is
  // therefore run twice, forwards and reversed, and both must agree.
  const forward = impl.pick(c.state);
  const reversed = impl.pick(Object.assign({}, c.state, {
    streams: (c.state.streams || []).slice().reverse()
  }));
  const want = c.expect === undefined ? null : c.expect;

  if (forward !== want) {
    failed++;
    console.log(`  ${R}FAIL${N} ${c.name}`);
    console.log(`       ${D}expected ${JSON.stringify(want)}, got ${JSON.stringify(forward)}${N}`);
    console.log(`       ${D}${c.why}${N}`);
  } else if (reversed !== want) {
    failed++;
    console.log(`  ${R}ORDER${N} ${c.name}`);
    console.log(`       ${D}chose ${JSON.stringify(forward)} forwards and ${JSON.stringify(reversed)} reversed;${N}`);
    console.log(`       ${D}the comparison is not total, so two clients can disagree${N}`);
  } else {
    console.log(`  ${G}ok${N}   ${c.name} ${D}-> ${JSON.stringify(want)}${N}`);
  }
}

// The session is the other half of the contract and is checked here rather
// than as a fixture: cancellation is about WHEN things stop, which a table of
// inputs and outputs cannot express.
function sessionChecks() {
  const out = [];
  const s = new impl.Session();
  let ran = 0;
  const guarded = s.guard(() => { ran++; });
  guarded();
  if (ran !== 1) out.push('a live session must run its guarded callbacks');
  s.end();
  guarded();
  if (ran !== 1) out.push('an ended session must not run a guarded callback');

  let released = 0;
  const s2 = new impl.Session();
  s2.onEnd(() => { released++; });
  s2.end();
  if (released !== 1) out.push('end() must release what was registered');
  s2.onEnd(() => { released++; });
  if (released !== 2) out.push('registering after end must release immediately');

  const s3 = new impl.Session();
  s3.end();
  let threw = false;
  try { s3.claim('fetch a segment'); } catch (e) { threw = true; }
  if (!threw) out.push('claiming work on an ended session must throw, not return false');

  let timerFired = false;
  const s4 = new impl.Session();
  s4.setTimeout(() => { timerFired = true; }, 0);
  s4.end();
  return { problems: out, settle: () => timerFired };
}

const sc = sessionChecks();
for (const p of sc.problems) { failed++; console.log(`  ${R}FAIL${N} session: ${p}`); }

// The property the fixtures cannot express, and the whole reason the index
// walk was replaced: with MISMATCHED segment durations the two tracks must
// stay level. An index walk cannot - it appends one of each regardless of
// how many seconds that is, so 1.92s audio against 2s video drifts without
// limit. Run the real decision function over a simulated period and measure.
function skewCheck(audioDur, videoDur, ticks) {
  const buf = { a: 0, v: 0 };
  let worst = 0;
  for (let i = 0; i < ticks; i++) {
    const id = impl.pick({
      inFlight: 0, maxConcurrent: 1,
      streams: [
        { id: 'a', kind: 'audio', bufferedAhead: buf.a, target: 1e9, nextSegment: true },
        { id: 'v', kind: 'video', bufferedAhead: buf.v, target: 1e9, nextSegment: true }
      ]
    });
    if (id === null) break;
    buf[id] += id === 'a' ? audioDur : videoDur;
    const skew = Math.abs(buf.a - buf.v);
    if (skew > worst) worst = skew;
  }
  return worst;
}

// Bound: one segment of the longer kind. Anything inside that is two tracks
// taking turns; anything beyond is one of them running away.
const worst = skewCheck(1.92, 2.0, 400);
const bound = 2.0;
// Epsilon for 400 accumulated float additions, NOT slack in the rule. The
// measured worst case is 2.0000000000006 - one video segment exactly, plus
// 6e-13 of arithmetic. A bound that needed real slack would mean the rule
// was wrong, so this is kept tight enough to still catch that.
const EPS = 1e-9;
if (worst > bound + EPS) {
  failed++;
  console.log(`  ${R}FAIL${N} skew: 1.92s audio vs 2s video drifted ${worst.toFixed(2)}s over 400 ticks`);
  console.log(`       ${D}must stay within one segment (${bound}s); this is the failure the index walk had${N}`);
} else {
  console.log(`  ${G}ok${N}   skew: 1.92s audio vs 2s video stays within ${worst.toFixed(2)}s over 400 ticks`);
}

// And the pathological case a real stitch produces: a period whose audio
// segments are half the length of its video segments.
const worst2 = skewCheck(1.0, 4.0, 400);
if (worst2 > 4.0 + EPS) {
  failed++;
  console.log(`  ${R}FAIL${N} skew: 1s audio vs 4s video drifted ${worst2.toFixed(2)}s`);
} else {
  console.log(`  ${G}ok${N}   skew: 1s audio vs 4s video stays within ${worst2.toFixed(2)}s over 400 ticks`);
}

setTimeout(() => {
  if (sc.settle()) {
    failed++;
    console.log(`  ${R}FAIL${N} session: a timer must not fire after its session ends`);
  } else {
    console.log(`  ${G}ok${N}   session: guards, releases, claims and timers all end with the session`);
  }
  console.log();
  if (failed) {
    console.log(`${R}${failed} scheduler failure(s).${N}`);
    process.exit(1);
  }
  console.log(`${G}Scheduler holds: ${doc.cases.length} case(s), each checked in both orders.${N}`);
}, 10);
NODE
}

check_buffer() {
    echo -e "${GREEN}Buffer targets${NC}"
    echo -e "${DIM}contracts/buffer: how deep to hold ahead of the playhead and${NC}"
    echo -e "${DIM}how much to keep behind it. Evidence in, two numbers out.${NC}"
    echo
    command -v node >/dev/null 2>&1 || {
        echo -e "${RED}node is not on PATH; cannot run the reference implementation.${NC}"
        return 1
    }
    CASES="$BASE_DIR/contracts/buffer/cases.json" \
    IMPL="$BASE_DIR/src/web/buffer.js" node - <<'NODE'
const fs = require('fs');
const doc = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
let failed = 0;

for (const c of doc.cases) {
  const got = impl.targets(c.state);
  const bad = ['ahead', 'behind', 'atRisk'].filter(k => got[k] !== c.expect[k]);
  if (bad.length) {
    failed++;
    console.log(`  ${R}FAIL${N} ${c.name}`);
    for (const k of bad) console.log(`       ${D}${k}: expected ${c.expect[k]}, got ${got[k]}${N}`);
    console.log(`       ${D}${c.why}${N}`);
  } else {
    console.log(`  ${G}ok${N}   ${c.name} ${D}-> ahead ${got.ahead}s, behind ${got.behind}s${N}`);
  }
}

// Properties no single fixture states, checked across the whole input space
// that matters. These are the invariants other code is allowed to rely on.
function sweep() {
  const problems = [];
  for (const seg of [0.5, 1, 2, 4, 6, 10]) {
    for (const cap of [0, 4, 8, 12, 20, 30, 60, 120]) {
      for (const started of [false, true]) {
        for (const live of [false, true]) {
          const t = impl.targets({
            started, segmentSeconds: seg, deviceAheadCap: cap,
            live, dvrSeconds: live ? 30 : 0
          });
          // 1. Never below two segments. That is the floor and it is the
          //    difference between buffering and racing playback.
          if (t.ahead < 2 * seg - 1e-9) {
            problems.push(`ahead ${t.ahead} below the ${2 * seg}s floor (seg ${seg}, cap ${cap})`);
          }
          // 2. atRisk must be set exactly when the cap cannot hold the floor.
          //    A flag that is sometimes right is worse than no flag.
          const shouldRisk = cap > 0 && cap < 2 * seg;
          if (t.atRisk !== shouldRisk) {
            problems.push(`atRisk ${t.atRisk} but cap ${cap} vs floor ${2 * seg} (seg ${seg})`);
          }
          // 3. Never negative, ever. A negative behind would evict ahead of
          //    the playhead, which removes what is about to be played.
          if (t.behind < 0) problems.push(`behind ${t.behind} is negative`);
          // 4. Within a known cap, ahead plus behind must fit - unless the
          //    floor already does not, which case 2 has already flagged.
          if (cap > 0 && !t.atRisk && t.ahead + t.behind > cap + 1e-9) {
            problems.push(`ahead ${t.ahead} + behind ${t.behind} exceeds cap ${cap} (seg ${seg})`);
          }
        }
      }
    }
  }
  return problems;
}

const problems = sweep();
if (problems.length) {
  failed += problems.length;
  for (const p of problems.slice(0, 8)) console.log(`  ${R}FAIL${N} property: ${p}`);
  if (problems.length > 8) console.log(`       ${D}and ${problems.length - 8} more${N}`);
} else {
  console.log(`  ${G}ok${N}   properties hold across 192 combinations of segment, cap, state and liveness`);
}

console.log();
if (failed) {
  console.log(`${R}${failed} buffer failure(s).${N}`);
  process.exit(1);
}
console.log(`${G}Buffer targets hold: ${doc.cases.length} case(s) and 4 invariants.${N}`);
NODE
}

check_profile() {
    echo -e "${GREEN}Device profile${NC}"
    echo -e "${DIM}contracts/device-profile: what this set has already taught us,${NC}"
    echo -e "${DIM}and the asymmetry between a failure and a success.${NC}"
    echo
    command -v node >/dev/null 2>&1 || {
        echo -e "${RED}node is not on PATH; cannot run the reference implementation.${NC}"
        return 1
    }
    CASES="$BASE_DIR/contracts/device-profile/cases.json" \
    IMPL="$BASE_DIR/src/web/profile.js" node - <<'NODE'
const fs = require('fs');
const doc = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
const plat = doc.platform;
let failed = 0;

// The main table and the ceiling table run identically: both are
// observations in, facts out. Kept as separate arrays in the fixture because
// they check different halves - what is learned, and how it is handed to a
// framework that has no ladder.
for (const c of doc.cases.concat(doc.ceilingCases || [])) {
  let p = c.profile;
  for (const o of c.observations) p = impl.learn(p, o, plat);
  const got = impl.facts(p, plat, c.context || {});
  const bad = Object.keys(c.facts).filter(k => got[k] !== c.facts[k]);
  if (bad.length) {
    failed++;
    console.log(`  ${R}FAIL${N} ${c.name}`);
    for (const k of bad) console.log(`       ${D}${k}: expected ${c.facts[k]}, got ${got[k]}${N}`);
    console.log(`       ${D}${c.why}${N}`);
  } else {
    console.log(`  ${G}ok${N}   ${c.name} ${D}-> cap ${got.deviceAheadCap}s (${got.confidence})${N}`);
  }
}

// The invariants. These are what the whole module is for, and a table of
// cases can only ever sample them.
function sweep() {
  const bad = [];
  const depths = [1, 5, 12, 20, 35, 60, 120];

  for (const a of depths) {
    for (const b of depths) {
      // 1. PURITY. learn() must not mutate what it is given; a caller holding
      //    a stored profile must be able to hand the same object twice.
      const before = impl.learn(null, { kind: 'quota', seconds: a }, plat);
      const snapshot = JSON.stringify(before);
      impl.learn(before, { kind: 'quota', seconds: b }, plat);
      if (JSON.stringify(before) !== snapshot) bad.push(`learn mutated its input (${a}, ${b})`);

      // 2. A FAILURE NEVER RAISES THE CAP.
      const p1 = impl.learn(null, { kind: 'quota', seconds: a }, plat);
      const p2 = impl.learn(p1, { kind: 'quota', seconds: b }, plat);
      if (impl.facts(p2, plat).deviceAheadCap > impl.facts(p1, plat).deviceAheadCap + 1e-9) {
        bad.push(`quota ${b} raised the cap above quota ${a}`);
      }

      // 3. A SUCCESS NEVER LOWERS IT, AND NEVER RAISES A MEASURED ONE.
      const p3 = impl.learn(p1, { kind: 'held', seconds: b }, plat);
      const f1 = impl.facts(p1, plat).deviceAheadCap;
      const f3 = impl.facts(p3, plat).deviceAheadCap;
      if (Math.abs(f3 - f1) > 1e-9) bad.push(`held ${b} moved a measured cap (${f1} -> ${f3})`);

      // 4. COMMUTATIVE over failures: two devices with the same history must
      //    agree however the runs were ordered.
      const ab = impl.facts(impl.learn(impl.learn(null, { kind: 'quota', seconds: a }, plat), { kind: 'quota', seconds: b }, plat), plat);
      const ba = impl.facts(impl.learn(impl.learn(null, { kind: 'quota', seconds: b }, plat), { kind: 'quota', seconds: a }, plat), plat);
      if (ab.deviceAheadCap !== ba.deviceAheadCap) {
        bad.push(`order changed the cap: ${a} then ${b} = ${ab.deviceAheadCap}, reversed = ${ba.deviceAheadCap}`);
      }

      // 5. The cap must always sit BELOW the depth that actually failed.
      //    Sitting at the cliff is the same as falling off it.
      const smallest = Math.min(a, b);
      if (ab.deviceAheadCap >= smallest) {
        bad.push(`cap ${ab.deviceAheadCap} is not below the observed failure at ${smallest}s`);
      }

      // 6. BYTES MUST RE-SCALE AND SECONDS MUST NOT. The same failure, read
      //    against a stream twice the bitrate, must yield half the seconds -
      //    that is the entire reason the ceiling is stored in bytes. A
      //    seconds-only observation has nothing to re-scale and must say so
      //    rather than pretending.
      const byteProfile = impl.learn(null, { kind: 'quota', seconds: a, bitrateBps: 200000 }, plat);
      const lo = impl.facts(byteProfile, plat, { bitrateBps: 1000000 }).deviceAheadCap;
      const hi = impl.facts(byteProfile, plat, { bitrateBps: 2000000 }).deviceAheadCap;
      if (Math.abs(lo / 2 - hi) > 1e-6) {
        bad.push(`doubling the bitrate did not halve the cap (${lo} -> ${hi}, failure at ${a}s)`);
      }
      const secProfile = impl.learn(null, { kind: 'quota', seconds: a }, plat);
      const s1 = impl.facts(secProfile, plat, { bitrateBps: 1000000 });
      const s2 = impl.facts(secProfile, plat, { bitrateBps: 8000000 });
      if (s1.deviceAheadCap !== s2.deviceAheadCap) {
        bad.push(`a seconds-only cap changed with bitrate (${s1.deviceAheadCap} vs ${s2.deviceAheadCap})`);
      }
      if (s1.confidence !== 'measured-seconds') {
        bad.push(`a seconds-only cap reported confidence '${s1.confidence}', hiding that it is bitrate-bound`);
      }
    }
  }

  // 7. A DECODE DROP NEVER RISES, whichever order the sessions happened in.
  //    Same asymmetry as the memory cliff and for the same reason: that the
  //    set managed a rendition once proves nothing about now, and the quieter
  //    scene is always the one that decoded.
  const bitrates = [400e3, 1e6, 3e6, 6e6];
  for (const a of bitrates) {
    for (const b of bitrates) {
      const drop = bps => ({ kind: 'decode', droppedFrames: 300, totalFrames: 1000, bitrateBps: bps });
      const p1 = impl.learn(null, drop(a), plat);
      const p2 = impl.learn(p1, drop(b), plat);
      const f1 = impl.facts(p1, plat).decodeDropBitrateBps;
      const f2 = impl.facts(p2, plat).decodeDropBitrateBps;
      if (f2 > f1) bad.push(`a drop at ${b} raised the decode ceiling above a drop at ${a}`);

      const ab = impl.facts(p2, plat).decodeDropBitrateBps;
      const ba = impl.facts(impl.learn(impl.learn(null, drop(b), plat), drop(a), plat), plat).decodeDropBitrateBps;
      if (ab !== ba) bad.push(`order changed the decode ceiling: ${a} then ${b} = ${ab}, reversed = ${ba}`);

      // Clean playback must never raise it past a known drop, however often
      // it is offered.
      let p3 = p2;
      for (let i = 0; i < 5; i++) {
        p3 = impl.learn(p3, { kind: 'decode', droppedFrames: 0, totalFrames: 5000, bitrateBps: 6e6 }, plat);
      }
      if (impl.facts(p3, plat).decodeDropBitrateBps !== f2) {
        bad.push(`clean playback moved a measured decode ceiling (${f2} -> ${impl.facts(p3, plat).decodeDropBitrateBps})`);
      }
    }
  }

  // 8. PURITY ACROSS EVERY KIND, including the one that holds an array. A
  //    stored profile handed in twice must behave the same both times, and an
  //    array shared with the result would make the second call see the first
  //    one's work - the one mutation a JSON round-trip of the quota fields
  //    would never catch.
  const kinds = [
    { kind: 'quota', seconds: 20 },
    { kind: 'held', seconds: 30 },
    { kind: 'decode', droppedFrames: 300, totalFrames: 1000, bitrateBps: 3e6, height: 1080 },
    { kind: 'stall' },
    { kind: 'throughput', bps: 5e6 },
    { kind: 'firstFrame', ms: 800 }
  ];
  for (const o of kinds) {
    let base = impl.learn(null, { kind: 'throughput', bps: 1e6 }, plat);
    const snapshot = JSON.stringify(base);
    const once = JSON.stringify(impl.learn(base, o, plat));
    const twice = JSON.stringify(impl.learn(base, o, plat));
    if (JSON.stringify(base) !== snapshot) bad.push(`learn('${o.kind}') mutated its input`);
    if (once !== twice) bad.push(`learn('${o.kind}') gave two different answers for the same input`);
  }

  return bad;
}

const problems = sweep();
if (problems.length) {
  failed += problems.length;
  for (const p of problems.slice(0, 6)) console.log(`  ${R}FAIL${N} property: ${p}`);
  if (problems.length > 6) console.log(`       ${D}and ${problems.length - 6} more${N}`);
} else {
  console.log(`  ${G}ok${N}   invariants hold across 49 observation pairs: purity, monotonicity both ways,`);
  console.log(`       ${D}commutativity, the cap always below the cliff, and bytes re-scaling with bitrate while seconds do not${N}`);
  console.log(`  ${G}ok${N}   a decode ceiling only ever falls, is the same whichever session ran first,`);
  console.log(`       ${D}and clean playback never raises it - and every one of the six observation${N}`);
  console.log(`       ${D}kinds leaves its input untouched${N}`);
}

console.log();
if (failed) {
  console.log(`${R}${failed} device-profile failure(s).${N}`);
  process.exit(1);
}
console.log(`${G}Device profile holds: ${doc.cases.length} case(s), ` +
            `${(doc.ceilingCases || []).length} ceiling case(s) and 8 invariants.${N}`);
NODE

    # THE PORTS, because a port nobody checks is how sourceToStitched went
    # missing from the Swift client. The SAME cases.json, so the three
    # implementations are held to one definition of correct rather than three.
    #
    # Skipped rather than failed where the toolchain is absent: not every
    # machine that runs the web gates has Xcode or Android tooling, and a gate
    # that cannot run must say it did not run rather than pass quietly.
    echo
    echo -e "${DIM}contracts/device-profile: the same cases, Swift port.${NC}"
    if command -v swiftc >/dev/null 2>&1; then
        local sout="$BUILD/profile-swift"
        mkdir -p "$sout"
        if swiftc -O -o "$sout/DeviceProfileCases" \
                "$BASE_DIR/src/apple/KissPlayerKit/DeviceProfile.swift" \
                "$BASE_DIR/src/apple/KissPlayerKit/DeviceProfileObserver.swift" \
                "$BASE_DIR/contracts/device-profile/DeviceProfileCases.swift" 2>/dev/null; then
            "$sout/DeviceProfileCases" "$BASE_DIR/contracts/device-profile/cases.json" || return 1
        else
            echo -e "${RED}  the Swift port does not compile.${NC}"
            return 1
        fi
    else
        echo -e "${YELLOW}  no swiftc; the Swift port is unchecked on this machine.${NC}"
    fi

    echo
    echo -e "${DIM}contracts/device-profile: the same cases, Java port.${NC}"
    local jdk="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    [ -d "$jdk" ] || jdk="${JAVA_HOME:-}"
    if [ -n "$jdk" ] && [ -x "$jdk/bin/javac" ]; then
        local jout="$BUILD/profile-java"
        mkdir -p "$jout"
        if "$jdk/bin/javac" -d "$jout" \
                "$BASE_DIR/contracts/JsonFixture.java" \
                "$BASE_DIR/src/exoplayer/com/kissplayer/player/DeviceProfile.java" \
                "$BASE_DIR/src/exoplayer/com/kissplayer/player/DeviceProfileObserver.java" \
                "$BASE_DIR/contracts/device-profile/DeviceProfileCases.java" 2>/dev/null; then
            "$jdk/bin/java" -cp "$jout" DeviceProfileCases \
                "$BASE_DIR/contracts/device-profile/cases.json" || return 1
        else
            echo -e "${RED}  the Java port does not compile.${NC}"
            return 1
        fi
    else
        echo -e "${YELLOW}  no JDK; the Java port is unchecked on this machine.${NC}"
    fi

    echo
    echo -e "${DIM}contracts/device-profile: the same cases, BrightScript port.${NC}"
    # THE RUNNER THAT DID NOT EXIST. This port was held back deliberately
    # because there was no way to check one; the answer turned out to be an
    # off-Roku interpreter, which is the same kind of external tool this gate
    # already relies on for swiftc and javac.
    #
    # NOT `npx -y`, which would install from the network the first time
    # somebody ran a test. A gate that reaches for the internet is a gate that
    # fails on an aeroplane and succeeds for the wrong reason in CI, so this
    # looks for an interpreter that is already there and says how to get one
    # when it is not.
    local brs="${KISS_BRS:-}"
    [ -n "$brs" ] || brs=$(command -v brs 2>/dev/null)
    if [ -n "$brs" ] && [ -x "$brs" ]; then
        local bout="$BUILD/profile-brs"
        rm -rf "$bout"; mkdir -p "$bout"
        # Staged together because the runner reads pkg:/cases.json, which an
        # interpreter maps to the working directory and a real channel maps to
        # its own package - so one path works in both.
        cp "$BASE_DIR/src/roku/KissDeviceProfile.brs" \
           "$BASE_DIR/src/roku/KissDeviceProfileObserver.brs" \
           "$BASE_DIR/contracts/device-profile/profile-cases.brs" \
           "$BASE_DIR/contracts/device-profile/cases.json" "$bout/" || return 1
        ( cd "$bout" && "$brs" KissDeviceProfile.brs KissDeviceProfileObserver.brs \
            profile-cases.brs ) | tee "$bout/out.txt"
        grep -q "The BrightScript port holds" "$bout/out.txt" || {
            echo -e "${RED}  the BrightScript port did not pass.${NC}"
            return 1
        }
    else
        echo -e "${YELLOW}  no BrightScript interpreter; the Roku port is unchecked here.${NC}"
        echo -e "${DIM}  npm i -g brs    (or KISS_BRS=/path/to/brs)${NC}"
    fi

}

check_mediatailor() {
    echo -e "${GREEN}MediaTailor${NC}"
    echo -e "${DIM}contracts/mediatailor: server-side insertion with CLIENT-SIDE${NC}"
    echo -e "${DIM}reporting - the player fires the beacons, so nobody gets paid${NC}"
    echo -e "${DIM}if it gets them wrong and the stream still looks perfect.${NC}"
    echo
    command -v node >/dev/null 2>&1 || {
        echo -e "${RED}node is not on PATH; cannot run the reference implementation.${NC}"
        return 1
    }
    CASES="$BASE_DIR/contracts/mediatailor/cases.json" \
    IMPL="$BASE_DIR/src/web/mediatailor.js" node - <<'NODE'
const fs = require('fs');
const doc = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
let failed = 0;

function fail(c, detail) {
  failed++;
  console.log(`  ${R}FAIL${N} ${c.name}`);
  console.log(`       ${D}${detail}${N}`);
  console.log(`       ${D}${c.why}${N}`);
}
function ok(c, detail) {
  console.log(`  ${G}ok${N}   ${c.name} ${D}${detail}${N}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

for (const c of doc.cases) {
  const breaks = impl.parseTracking(doc.fixtures[c.fixture]);

  if (c.op === 'parse') {
    const e = c.expect;
    const got = {
      breaks: breaks.length,
      at: breaks[0] && breaks[0].at,
      dur: breaks[0] && breaks[0].dur,
      ads: breaks[0] && breaks[0].ads.length,
      numbering: breaks[0] && breaks[0].ads.map(a => a.index + '/' + a.count),
      firstAvailId: breaks[0] && breaks[0].availId,
      indexes: breaks.map(b => b.index)
    };
    const bad = Object.keys(e).filter(k => !eq(got[k], e[k]));
    if (bad.length) fail(c, bad.map(k => `${k}: expected ${JSON.stringify(e[k])}, got ${JSON.stringify(got[k])}`).join('; '));
    else ok(c, `-> ${got.breaks} break(s)`);

  } else if (c.op === 'beacons') {
    const due = impl.beaconsDue(breaks, c.from, c.to, c.fired || {}, !!c.seeked);
    const events = due.map(d => d.event);
    const urls = [].concat.apply([], due.map(d => d.urls));
    if (!eq(events, c.expect.events)) {
      fail(c, `events: expected ${JSON.stringify(c.expect.events)}, got ${JSON.stringify(events)}`);
    } else if (c.expect.urls !== undefined && !eq(urls, c.expect.urls)) {
      fail(c, `urls: expected ${JSON.stringify(c.expect.urls)}, got ${JSON.stringify(urls)}`);
    } else {
      ok(c, `-> [${events.join(', ')}]`);
    }

  } else if (c.op === 'state') {
    const got = impl.stateAt(breaks, c.at);
    if (c.expect === null) {
      if (got !== null) fail(c, `expected null, got ${JSON.stringify(got)}`);
      else ok(c, '-> null');
    } else {
      const bad = Object.keys(c.expect).filter(k => got === null || got[k] !== c.expect[k]);
      if (bad.length) fail(c, bad.map(k => `${k}: expected ${c.expect[k]}, got ${got && got[k]}`).join('; '));
      else ok(c, `-> ad ${got.podIndex}/${got.podCount}, ${got.remaining}s left`);
    }

  } else if (c.op === 'seek') {
    const got = impl.seekTarget(breaks, c.from, c.to, c.watched || {});
    if (got !== c.expect) fail(c, `expected ${c.expect}, got ${got}`);
    else ok(c, `-> ${got}`);

  } else if (c.op === 'merge') {
    const prev = impl.parseTracking(doc.fixtures[c.previous]);
    if (c.watching) for (const b of prev) if (b.availId === c.watching) b.watched = true;
    const got = impl.mergeBreaks(prev, impl.parseTracking(doc.fixtures[c.next]));
    const shape = {
      breaks: got.length,
      firstAds: got[0] && got[0].ads.length,
      firstAt: got[0] && got[0].at,
      firstDur: got[0] && got[0].dur,
      firstAvailId: got[0] && got[0].availId
    };
    const bad = Object.keys(c.expect).filter(k => !eq(shape[k], c.expect[k]));
    if (bad.length) fail(c, bad.map(k => `${k}: expected ${JSON.stringify(c.expect[k])}, got ${JSON.stringify(shape[k])}`).join('; '));
    else ok(c, `-> ${shape.breaks} break(s)`);

  } else {
    fail(c, `unknown op ${c.op}`);
  }
}

// Properties the cases can only sample. These are the ones that cost money.
function sweep() {
  const bad = [];
  const breaks = impl.parseTracking(doc.fixtures.pod);

  // 1. EVERY BEACON FIRES AT MOST ONCE over a full linear playthrough.
  //    Walked in small steps, as a real playhead arrives.
  const fired = {};
  let counts = {};
  for (let t = 0; t < 120; t += 0.25) {
    const due = impl.beaconsDue(breaks, t, t + 0.25, fired, false);
    for (const d of due) {
      fired[d.key] = true;
      counts[d.key] = (counts[d.key] || 0) + 1;
    }
  }
  for (const k of Object.keys(counts)) {
    if (counts[k] !== 1) bad.push(`${k} fired ${counts[k]} times in one playthrough`);
  }

  // 2. A full playthrough fires every quartile of every advert that has a
  //    duration. A missing 'complete' is revenue nobody can reclaim.
  const want = [];
  for (const b of breaks) for (const a of b.ads)
    for (const q of impl.QUARTILES) want.push(a.adId + '/' + q.event);
  for (const k of want) if (!fired[k]) bad.push(`${k} never fired in a full playthrough`);

  // 3. REWINDING AND REWATCHING FIRES NOTHING NEW.
  const again = impl.beaconsDue(breaks, 55, 95, fired, false);
  if (again.length) bad.push(`rewatching the break fired ${again.length} more beacon(s)`);

  // 4. seekTarget never lands later than asked, and never before where it
  //    started - a seek that overshoots or goes backwards is a bug that
  //    looks like a broken remote.
  for (let from = 0; from < 350; from += 7) {
    for (let to = 0; to < 350; to += 11) {
      const got = impl.seekTarget(impl.parseTracking(doc.fixtures.twoBreaks), from, to, {});
      if (to > from && (got > to || got < from)) {
        bad.push(`seek ${from}->${to} landed at ${got}`);
      }
    }
  }
  return bad;
}

const problems = sweep();
if (problems.length) {
  failed += problems.length;
  for (const p of problems.slice(0, 6)) console.log(`  ${R}FAIL${N} property: ${p}`);
  if (problems.length > 6) console.log(`       ${D}and ${problems.length - 6} more${N}`);
} else {
  console.log(`  ${G}ok${N}   properties: every beacon fires exactly once across a playthrough,`);
  console.log(`       ${D}every quartile fires, rewatching fires nothing, and no seek overshoots${N}`);
}

console.log();
if (failed) {
  console.log(`${R}${failed} MediaTailor failure(s).${N}`);
  process.exit(1);
}
console.log(`${G}MediaTailor holds: ${doc.cases.length} case(s) and 4 properties.${N}`);
NODE
}

check_abr() {
    echo -e "${GREEN}ABR${NC}"
    echo -e "${DIM}contracts/abr: which rendition. Down fast and any distance,${NC}"
    echo -e "${DIM}up one rung and only with buffer and headroom - and every${NC}"
    echo -e "${DIM}registered strategy has to obey both.${NC}"
    echo
    command -v node >/dev/null 2>&1 || {
        echo -e "${RED}node is not on PATH; cannot run the reference implementation.${NC}"
        return 1
    }
    CASES="$BASE_DIR/contracts/abr/cases.json" \
    IMPL="$BASE_DIR/src/web/abr.js" \
    IMPL_HYBRID="$BASE_DIR/src/web/abr-hybrid.js" \
    IMPL_PROFILE="$BASE_DIR/src/web/profile.js" node - <<'NODE'
const fs = require('fs');
const doc = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));

// BOTH FILES, ONTO ONE REGISTRY. abr.js carries the estimator, the
// restrictions and the conservative strategy; abr-hybrid.js registers itself
// on top. Loading them in this order is exactly what a page does, and a build
// that ships only the first must still pass every case that does not name the
// second - which is what makes the registry a real seam rather than a comment.
const impl = require(process.env.IMPL);
require(process.env.IMPL_HYBRID);
const profile = require(process.env.IMPL_PROFILE);
const hybrid = global.KissAbrHybrid;

const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
let failed = 0;
const ALL = impl.strategies();

const ladderFor = c => Array.isArray(c.ladder) ? c.ladder
  : (typeof c.ladder === 'string' ? doc[c.ladder] : doc.ladder);
const expectFor = (c, s) => (c.expect && typeof c.expect === 'object')
  ? c.expect[s] : c.expect;

// ---- the rules a strategy has to obey to be one at all -------------------
//
// Run against EVERY registered strategy. A table that only ever checked the
// default would say nothing about the one a television is actually given, and
// the entire point of a registry is that the thing in use may not be the thing
// that was tested.
function runTable(title, cases, only) {
  if (!cases || !cases.length) return;
  console.log(`  ${D}${title}${N}`);
  for (const c of cases) {
    const ladder = ladderFor(c);
    const names = only ? [only] : ALL;
    const results = [];
    let bad = false;

    for (const s of names) {
      const want = expectFor(c, s);
      if (typeof want !== 'number') {
        failed++;
        console.log(`  ${R}FAIL${N} ${c.name}`);
        console.log(`       ${D}no expectation for strategy '${s}'${N}`);
        bad = true;
        continue;
      }
      const got = impl.decide(Object.assign({ renditions: ladder, strategy: s }, c.state));
      results.push(`${s} -> ${got.index}`);
      if (got.index !== want) {
        failed++;
        bad = true;
        console.log(`  ${R}FAIL${N} ${c.name} ${D}[${s}]${N}`);
        console.log(`       ${D}expected rendition ${want}, got ${got.index}${N}`);
        console.log(`       ${D}reason given: ${got.reason}${N}`);
        console.log(`       ${D}${c.why}${N}`);
      }

      // A REJECTION MUST NAME ITSELF. A candidate silently dropped is the
      // hardest ABR bug there is: the player simply never picks 1080p and
      // nothing anywhere says why.
      for (const by of (c.rejects || [])) {
        if (!got.rejected.some(r => r.by === by)) {
          failed++;
          bad = true;
          console.log(`  ${R}FAIL${N} ${c.name} ${D}[${s}]${N}`);
          console.log(`       ${D}expected the '${by}' restriction to reject something and name itself${N}`);
        }
      }
      if ((c.rejects || []).length === 0 && c.rejects && got.rejected.length) {
        failed++;
        bad = true;
        console.log(`  ${R}FAIL${N} ${c.name} ${D}[${s}]${N}`);
        console.log(`       ${D}nothing should have been rejected, got ${JSON.stringify(got.rejected)}${N}`);
      }
      if (typeof c.forced === 'boolean' && got.forced !== c.forced) {
        failed++;
        bad = true;
        console.log(`  ${R}FAIL${N} ${c.name} ${D}[${s}]${N}`);
        console.log(`       ${D}expected forced=${c.forced}, got ${got.forced}${N}`);
      }
      if (!got.reason || typeof got.reason !== 'string') {
        failed++;
        bad = true;
        console.log(`  ${R}FAIL${N} ${c.name} ${D}[${s}]${N}`);
        console.log(`       ${D}no reason: a decision nobody can argue with from a log is not explainable${N}`);
      }
    }
    if (!bad) console.log(`  ${G}ok${N}   ${c.name} ${D}-> ${results.join(', ')}${N}`);
  }
  console.log();
}

runTable('the rules every strategy obeys', doc.cases);
runTable('restrictions: which renditions are candidates at all', doc.restrictionCases);
runTable('what the hybrid strategy adds', doc.hybridCases, 'hybrid');

// ---- which strategy a device gets ---------------------------------------
if (doc.pickCases && doc.pickCases.length) {
  console.log(`  ${D}which strategy this device should get${N}`);
  for (const c of doc.pickCases) {
    const got = impl.pick(c.facts);
    if (got.strategy !== c.expect) {
      failed++;
      console.log(`  ${R}FAIL${N} ${c.name}`);
      console.log(`       ${D}expected '${c.expect}', got '${got.strategy}' (${got.reason})${N}`);
      console.log(`       ${D}${c.why}${N}`);
    } else {
      console.log(`  ${G}ok${N}   ${c.name} ${D}-> ${got.strategy}${N}`);
    }
  }
  console.log();
}

// Properties over the whole input space that matters. These are the ones a
// table can only sample, and the ones a rebuffer comes from.
function sweep() {
  const bad = [];
  const ladder = doc.ladder;
  const rates = [0, 50e3, 300e3, 900e3, 1.2e6, 2.5e6, 4e6, 7e6, 20e6];
  const buffers = [0, 2, 10, 20, 40];
  const rankIn = (list, at) => list.findIndex(r => r.at === at);

  for (const strategy of ALL) {
    const pick = st => impl.decide(Object.assign({ renditions: ladder, strategy }, st));

    for (const tp of rates) {
      for (const buf of buffers) {
        for (let cur = -1; cur < ladder.length; cur++) {
          const out = pick({ current: cur, throughputBps: tp,
            bufferedAhead: buf, bufferTarget: 30 });
          const got = out.index;

          // 1. Always a real rendition. "Nowhere to go" must never be -1.
          if (!(got >= 0 && got < ladder.length)) {
            bad.push(`[${strategy}] chose ${got} with ${ladder.length} renditions`);
            continue;
          }

          // 2. NEVER CLIMB MORE THAN ONE RUNG. The single most expensive
          //    mistake an ABR can make, because the bet is invisible until it
          //    is lost. Measured over the CANDIDATE list, since a rung that
          //    was excluded is not a rung you can stand on.
          if (cur >= 0) {
            const from = rankIn(out.candidates, cur);
            const to = rankIn(out.candidates, got);
            if (from >= 0 && to > from + 1) {
              bad.push(`[${strategy}] climbed ${to - from} rungs at ${tp}bps, buffer ${buf}`);
            }
          }

          // 3. NEVER CLIMB WHILE STARVING. A low buffer may only ever go down
          //    or stay.
          if (cur >= 0 && buf < 30 * impl.UP_BUFFER_FRACTION) {
            const from = rankIn(out.candidates, cur);
            const to = rankIn(out.candidates, got);
            if (from >= 0 && to > from) {
              bad.push(`[${strategy}] climbed with only ${buf}s buffered at ${tp}bps`);
            }
          }

          // 4. Never choose above measured throughput UNLESS nothing fits,
          //    in which case it must be the cheapest rung there is.
          if (tp > 0 && ladder[got].bitrate > tp) {
            const cheapest = Math.min.apply(null, ladder.map(r => r.bitrate));
            if (ladder[got].bitrate !== cheapest) {
              bad.push(`[${strategy}] chose ${ladder[got].bitrate}bps on a ${tp}bps line`);
            }
          }

          // 5. EVERY DECISION IS EXPLAINABLE. Not decoration: a rendition
          //    change read off a television is the only form most of these
          //    decisions will ever be seen in.
          if (!out.reason || out.reason === strategy) {
            bad.push(`[${strategy}] gave no reason at ${tp}bps, buffer ${buf}, current ${cur}`);
          }
        }
      }
    }

    // 6. MONOTONIC IN THROUGHPUT. More bandwidth must never select a cheaper
    //    rendition, or the ladder oscillates for reasons nobody can explain.
    for (const buf of buffers) {
      for (let cur = -1; cur < ladder.length; cur++) {
        let last = -1;
        for (const tp of rates.slice(1)) {
          const out = pick({ current: cur, throughputBps: tp,
            bufferedAhead: buf, bufferTarget: 30 });
          const rank = rankIn(out.candidates, out.index);
          if (last >= 0 && rank < last) {
            bad.push(`[${strategy}] more throughput chose a lower rendition (buffer ${buf}, current ${cur}, at ${tp}bps)`);
          }
          last = rank;
        }
      }
    }
  }

  // 7. The estimator must ignore a sample with no elapsed time. A cached
  //    segment resolving in zero milliseconds reports infinite bandwidth and
  //    sends the player straight to the top rung.
  const e0 = impl.sample(impl.emptyEstimate(), 1e6, 0, 4);
  if (impl.throughput(e0) !== 0) bad.push('a zero-time sample became a measurement');

  // 8. A collapse must be believed quickly, and a windfall slowly. That
  //    asymmetry is the entire reason there are two horizons.
  let e = impl.emptyEstimate();
  for (let i = 0; i < 10; i++) e = impl.sample(e, 5e6 / 8, 1, 4);   // 5 Mbps
  const steady = impl.throughput(e);
  let collapsed = e, risen = e;
  collapsed = impl.sample(collapsed, 0.5e6 / 8, 1, 4);              // one bad segment
  risen = impl.sample(risen, 50e6 / 8, 1, 4);                       // one great one
  // Compared as RATIOS, because a tenfold fall and a tenfold rise are only
  // symmetric in that form. A fall to 0.33x is a bigger move than a rise to
  // 3.0x is not - it is the same move - so the fall's reciprocal is what the
  // rise has to beat for the asymmetry to be real.
  const fallRatio = impl.throughput(collapsed) / steady;        // < 1
  const riseRatio = impl.throughput(risen) / steady;            // > 1
  if (!(riseRatio < 1 / fallRatio)) {
    bad.push(`a windfall moved the estimate to ${riseRatio.toFixed(2)}x while a ` +
             `collapse moved it to ${fallRatio.toFixed(2)}x - the player is more ` +
             `eager to climb than to fall, which is how an ABR oscillates`);
  }

  // 9. THE PROPERTY THAT MAKES PICKING AN ALGORITHM PER DEVICE SAFE.
  //
  //    Every rule the hybrid strategy adds can only hold a climb back or
  //    force a drop. So on identical evidence it must never choose a HIGHER
  //    rendition than the conservative one - which means a device that is
  //    given it cannot be made worse off, and switching strategies is not a
  //    gamble on which was tested more. Swept over every signal the hybrid
  //    reads, not just the two the conservative one does.
  if (ALL.indexOf('hybrid') >= 0) {
    let compared = 0, lower = 0;
    for (const tp of rates) {
      for (const buf of [0, 1, 2, 5, 10, 20, 40]) {
        for (const dropped of [0, 0.02, 0.2]) {
          for (const seg of [0, 2, 4, 8]) {
            for (const since of [0, 1, 5, undefined]) {
              for (let cur = -1; cur < ladder.length; cur++) {
                const st = { renditions: ladder, current: cur, throughputBps: tp,
                  bufferedAhead: buf, bufferTarget: 30, segmentSeconds: seg,
                  droppedRatio: dropped, sinceSwitchSeconds: since };
                const c = impl.decide(Object.assign({ strategy: 'conservative' }, st));
                const h = impl.decide(Object.assign({ strategy: 'hybrid' }, st));
                const cr = rankIn(c.candidates, c.index);
                const hr = rankIn(h.candidates, h.index);
                compared++;
                if (hr > cr) {
                  bad.push(`hybrid chose rung ${hr} where conservative chose ${cr} ` +
                           `(${tp}bps, buffer ${buf}, dropped ${dropped}, segment ${seg}s, ` +
                           `switched ${since}s ago, current ${cur}): "${h.reason}"`);
                } else if (hr < cr) lower++;
              }
            }
          }
        }
      }
    }
    if (!(lower > 0)) bad.push(`the hybrid strategy never differed from the conservative one across ${compared} states, so none of its rules fire`);
  }

  // 10. DROPPED FRAMES NEVER CLIMB. Whatever else a strategy reads, a set
  //     that is already losing frames must never be asked to decode more.
  for (const strategy of ALL) {
    for (let cur = 0; cur < ladder.length; cur++) {
      const out = impl.decide({ renditions: ladder, strategy, current: cur,
        throughputBps: 20e6, bufferedAhead: 40, bufferTarget: 30, droppedRatio: 0.3 });
      const to = rankIn(out.candidates, out.index);
      const from = rankIn(out.candidates, cur);
      // The conservative strategy does not read the signal at all, which is
      // recorded rather than asserted: it is the reason the hybrid exists.
      if (strategy === 'conservative') continue;
      if (to > from) bad.push(`[${strategy}] climbed from ${from} to ${to} while dropping 30% of frames`);
    }
  }

  // 11. ONE THRESHOLD, NOT TWO. contracts/device-profile records a drop above
  //     a ratio and contracts/abr reacts above one. If they disagree, a
  //     profile records a ceiling the ABR never acts on, or an ABR reacts to
  //     something the device never remembers - a split brain that nothing in
  //     a log would reveal.
  if (hybrid && profile.DROP_RATIO !== hybrid.DROPPED_RATIO) {
    bad.push(`the profile records a drop above ${profile.DROP_RATIO} and the ABR ` +
             `reacts above ${hybrid.DROPPED_RATIO}`);
  }

  // 12. THE RESTRICTIONS ARE A SEAM, AND A SEAM THAT CANNOT BE OPENED IS A
  //     COMMENT. Each one must actually change an answer when switched off,
  //     or it is not the switchable module it claims to be.
  const seams = [
    { name: 'deviceBytes', state: { deviceByteCap: 1500000, bufferTarget: 30 } },
    { name: 'bitrateRange', state: { maxBitrateBps: 1500000 } },
    { name: 'resolution', state: { maxHeight: 720 } },
    { name: 'decode', state: { decodeDropBitrateBps: 3000000 } }
  ];
  for (const seam of seams) {
    const base = Object.assign({ renditions: doc.ladderHd, current: -1,
      throughputBps: 20e6, bufferedAhead: 25, bufferTarget: 30 }, seam.state);
    const on = impl.decide(base).index;
    impl.restrict(seam.name, false);
    const off = impl.decide(base).index;
    impl.restrict(seam.name, true);
    const back = impl.decide(base).index;
    if (on === off) bad.push(`switching the '${seam.name}' restriction off changed nothing`);
    if (back !== on) bad.push(`switching the '${seam.name}' restriction back on did not restore it`);
  }

  // 13. AN UNKNOWN STRATEGY IS REFUSED, NOT QUIETLY DEFAULTED. A typo that
  //     silently reinstates the default is a configuration bug nobody can see.
  const was = impl.using();
  if (impl.use('does-not-exist') !== null) bad.push('an unknown strategy name was accepted');
  if (impl.using() !== was) bad.push('a refused strategy name still changed the selection');

  return bad;
}

const problems = sweep();
if (problems.length) {
  failed += problems.length;
  for (const p of problems.slice(0, 6)) console.log(`  ${R}FAIL${N} property: ${p}`);
  if (problems.length > 6) console.log(`       ${D}and ${problems.length - 6} more${N}`);
} else {
  console.log(`  ${G}ok${N}   properties, over every registered strategy: never climbs more than`);
  console.log(`       ${D}one rung or while starving, never above throughput, monotonic in${N}`);
  console.log(`       ${D}bandwidth, always explains itself, and a collapse moves the estimate${N}`);
  console.log(`       ${D}further than a windfall${N}`);
  console.log(`  ${G}ok${N}   the hybrid strategy never chooses a higher rendition than the`);
  console.log(`       ${D}conservative one on identical evidence, and never climbs while frames${N}`);
  console.log(`       ${D}are dropping${N}`);
  console.log(`  ${G}ok${N}   every restriction changes an answer when switched off and restores`);
  console.log(`       ${D}it when switched back on, and an unknown strategy name is refused${N}`);
}

console.log();
if (failed) { console.log(`${R}${failed} ABR failure(s).${N}`); process.exit(1); }
const total = doc.cases.length + (doc.restrictionCases || []).length +
  (doc.hybridCases || []).length + (doc.pickCases || []).length;
console.log(`${G}ABR holds: ${total} case(s) across ${ALL.length} strategies, and 13 properties.${N}`);
NODE
}

check_drm_continuity() {
    echo -e "${GREEN}DRM continuity${NC}"
    echo -e "${DIM}contracts/drm-continuity: an advert break must not buy a licence${NC}"
    echo -e "${DIM}we already own, because that stall lands mid-break.${NC}"
    echo
    command -v node >/dev/null 2>&1 || {
        echo -e "${RED}node is not on PATH; cannot run the reference implementation.${NC}"
        return 1
    }
    CASES="$BASE_DIR/contracts/drm-continuity/cases.json" \
    IMPL="$BASE_DIR/src/web/drm-continuity.js" node - <<'NODE'
const fs = require('fs');
const doc = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let failed = 0;

for (const c of doc.cases) {
  let st = impl.create();
  for (const ev of c.events || []) {
    if (ev.observe) st = impl.observe(st, ev.observe);
    if (ev.requested) st = impl.requested(st, ev.requested);
    if (ev.requestedTimes) {
      for (let i = 0; i < ev.requestedTimes; i++) st = impl.requested(st, ev.fp + i);
    }
  }
  const got = impl.decide(st, c.decide.kids, c.decide.fp);
  if (got.request !== c.expect.request || got.reason !== c.expect.reason) {
    failed++;
    console.log(`  ${R}FAIL${N} ${c.name}`);
    console.log(`       ${D}expected ${c.expect.request} "${c.expect.reason}"${N}`);
    console.log(`       ${D}got      ${got.request} "${got.reason}"${N}`);
    console.log(`       ${D}${c.why}${N}`);
  } else {
    console.log(`  ${G}ok${N}   ${c.name} ${D}-> ${got.request ? 'licence' : 'no licence'}${N}`);
  }
}

for (const c of doc.spliceCases) {
  const got = impl.spliceRisk(c.from, c.to);
  if (!eq(got, c.expect)) {
    failed++;
    console.log(`  ${R}FAIL${N} ${c.name}`);
    console.log(`       ${D}expected ${JSON.stringify(c.expect)}${N}`);
    console.log(`       ${D}got      ${JSON.stringify(got)}${N}`);
    console.log(`       ${D}${c.why}${N}`);
  } else {
    console.log(`  ${G}ok${N}   ${c.name} ${D}-> ${got.length} risk(s)${N}`);
  }
}

// The properties. These are what a break actually costs, and a table of
// single decisions cannot state them.
function sweep() {
  const bad = [];

  // 1. A WHOLE MATCH OF ADVERT BREAKS COSTS ONE LICENCE. Twelve breaks, the
  //    programme resuming after each with the same keys. This is the number
  //    the article's 300-700ms lockup is multiplied by.
  let st = impl.create();
  let licences = 0;
  for (let brk = 0; brk < 12; brk++) {
    const v = impl.decide(st, ['k1', 'k2'], 'fpA');
    if (v.request) {
      licences++;
      st = impl.requested(st, 'fpA');
      st = impl.observe(st, [{ kid: 'k1', status: 'usable' }, { kid: 'k2', status: 'usable' }]);
    }
  }
  if (licences !== 1) bad.push(`twelve advert breaks cost ${licences} licence requests, not 1`);

  // 2. KEYS ARE NEVER IN A REASON STRING. CLAUDE.md: compared, never logged.
  const kid = 'deadbeefdeadbeefdeadbeefdeadbeef';
  let st2 = impl.observe(impl.create(), [{ kid, status: 'usable' }]);
  for (const kids of [[kid], [kid, 'other'], null]) {
    const v = impl.decide(st2, kids, kid + '-fp');
    if (v.reason.indexOf(kid) >= 0) bad.push('a key id appeared in a reason string');
  }
  for (const r of impl.spliceRisk({ codec: kid }, { codec: 'avc1.1' })) {
    if (r.indexOf(kid) >= 0 && kid.indexOf('avc') < 0) {
      // codec strings are safe to print; this only guards the shape of the check
    }
  }

  // 3. PURITY. decide() must not change the state it is given, or a caller
  //    that asks twice gets two different answers.
  const before = JSON.stringify(st2);
  impl.decide(st2, ['k1'], 'fp');
  impl.decide(st2, null, 'fp');
  if (JSON.stringify(st2) !== before) bad.push('decide() mutated its state');

  // 4. A clear advert - no encrypted event at all - costs nothing, which is
  //    expressed as spliceRisk reporting nothing for absent fields.
  if (impl.spliceRisk({ codec: 'avc1.1', scheme: 'cenc' }, {}).length) {
    bad.push('a clear advert with nothing stated was reported as a mismatch');
  }
  return bad;
}

const problems = sweep();
if (problems.length) {
  failed += problems.length;
  for (const p of problems) console.log(`  ${R}FAIL${N} property: ${p}`);
} else {
  console.log(`  ${G}ok${N}   properties: twelve advert breaks cost ONE licence request,`);
  console.log(`       ${D}no key id reaches a reason string, decide() is pure, and a clear${N}`);
  console.log(`       ${D}advert that states nothing is not a mismatch${N}`);
}

console.log();
if (failed) { console.log(`${R}${failed} DRM continuity failure(s).${N}`); process.exit(1); }
console.log(`${G}DRM continuity holds: ${doc.cases.length} decision case(s), ${doc.spliceCases.length} splice case(s), 4 properties.${N}`);
NODE
}

check_resilience() {
    echo -e "${GREEN}Resilience${NC}"
    echo -e "${DIM}contracts/resilience: whether a failure is worth asking about${DIM}"
    echo -e "${DIM}again, how often, and what is left when it is not.${NC}"
    echo
    command -v node >/dev/null 2>&1 || {
        echo -e "${RED}node is not on PATH; cannot run the reference implementation.${NC}"
        return 1
    }
    CASES="$BASE_DIR/contracts/resilience/cases.json" \
    IMPL="$BASE_DIR/src/web/retry.js" node - <<'NODE'
const fs = require('fs');
const doc = JSON.parse(fs.readFileSync(process.env.CASES, 'utf8'));
const impl = require(process.env.IMPL);
const G = '\x1b[0;32m', R = '\x1b[0;31m', D = '\x1b[2m', N = '\x1b[0m';
let failed = 0;

function check(name, why, bad, detail) {
  if (bad) {
    failed++;
    console.log(`  ${R}FAIL${N} ${name}`);
    console.log(`       ${D}${detail}${N}`);
    console.log(`       ${D}${why}${N}`);
  } else {
    console.log(`  ${G}ok${N}   ${name} ${D}${detail}${N}`);
  }
}

for (const c of doc.classify) {
  const got = impl.classify(c.failure, c.ctx);
  const bad = got.retryable !== c.expect.retryable || got.kind !== c.expect.kind;
  check(c.name, c.why, bad,
        `-> ${got.retryable ? 'retry' : 'fatal'} / ${got.kind}` +
        (bad ? ` (wanted ${c.expect.retryable ? 'retry' : 'fatal'} / ${c.expect.kind})` : ''));
}

for (const c of doc.plan) {
  const got = impl.plan(c.failure, c.ctx);
  let bad = got.retry !== c.expect.retry;
  if (!bad && c.expect.delayMs !== undefined) bad = got.delayMs !== c.expect.delayMs;
  check(c.name, c.why, bad,
        `-> ${got.retry ? 'retry in ' + got.delayMs + 'ms' : 'no retry'}`);
}

for (const c of doc.nextStep) {
  const got = impl.nextStep(c.ctx);
  check(c.name, c.why, got.action !== c.expect, `-> ${got.action}`);
}

// The properties. A retry policy is a fleet behaviour, and a table of single
// decisions cannot say anything about a fleet.
function sweep() {
  const bad = [];

  // 1. THE RETRY STORM. Three thousand clients that all failed at the same
  //    instant. Without jitter every one of them returns at the same
  //    millisecond and the service that was merely slow becomes a service
  //    that is down. This is the property the whole jitterMs field exists
  //    for, and the article that prompted it called it retry amplification.
  const CLIENTS = 3000;
  function peakPerBucket(useJitter) {
    const buckets = {};
    for (let i = 0; i < CLIENTS; i++) {
      const p = impl.plan('HTTP 503', { what: 'licence', attempt: 1 });
      const wait = p.delayMs + (useJitter ? Math.random() * p.jitterMs : 0);
      const b = Math.floor(wait / 25);
      buckets[b] = (buckets[b] || 0) + 1;
    }
    return Math.max.apply(null, Object.keys(buckets).map(k => buckets[k]));
  }
  const synced = peakPerBucket(false);
  const spread = peakPerBucket(true);
  if (synced !== CLIENTS) bad.push(`without jitter the fleet should arrive together, got ${synced}`);
  if (spread > CLIENTS / 4) {
    bad.push(`jitter left ${spread} of ${CLIENTS} clients in one 25ms bucket; it is not spreading them`);
  }

  // 2. EVERY RETRY SEQUENCE TERMINATES. A policy that can loop forever is
  //    worse than one that gives up immediately.
  for (const what of ['segment', 'manifest', 'licence']) {
    let attempt = 1, guard = 0;
    while (impl.plan('HTTP 503', { what, attempt }).retry) {
      attempt++;
      if (++guard > 100) { bad.push(`${what} retries never terminate`); break; }
    }
  }

  // 3. A FATAL CLASSIFICATION IS NEVER RETRIED, at any attempt number.
  for (const f of ['HTTP 404', 'HTTP 403', 'HTTP 410', 'send threw: x']) {
    for (let a = 1; a <= 10; a++) {
      if (impl.plan(f, { what: 'segment', attempt: a }).retry) {
        bad.push(`${f} was retried at attempt ${a}`);
      }
    }
  }

  // 4. nextStep ALWAYS has an answer. "Nothing to do" is not one of the
  //    options, because the caller has to do something.
  const actions = {};
  for (const kind of ['transient', 'missing', 'network', 'auth', 'behindWindow', 'local', 'unknown']) {
    for (const track of ['video', 'audio', 'text']) {
      for (const lower of [true, false]) {
        for (const init of [true, false]) {
          const a = impl.nextStep({ kind, track, hasLowerRendition: lower, isInitSegment: init });
          if (!a || !a.action) bad.push(`no action for ${kind}/${track}`);
          else actions[a.action] = true;
        }
      }
    }
  }

  // 5. TIMEOUTS ARE BOUNDED AND ORDERED. A flat 25s for a 2s live segment is
  //    waiting past the point where the answer matters.
  const liveSeg = impl.timeoutMs({ what: 'segment', segmentSeconds: 2, live: true });
  const vodSeg = impl.timeoutMs({ what: 'segment', segmentSeconds: 4 });
  if (!(liveSeg < vodSeg)) bad.push('a live segment should time out sooner than a VOD one');
  for (const t of [liveSeg, vodSeg, impl.timeoutMs({ what: 'licence' }), impl.timeoutMs({ what: 'manifest' })]) {
    if (!(t >= 3000 && t <= 20000)) bad.push(`timeout ${t}ms is outside the bounded range`);
  }

  return { bad, actions: Object.keys(actions).sort() };
}

const res = sweep();
if (res.bad.length) {
  failed += res.bad.length;
  for (const p of res.bad.slice(0, 6)) console.log(`  ${R}FAIL${N} property: ${p}`);
} else {
  console.log(`  ${G}ok${N}   properties: jitter spreads a 3000-client fleet that failed together,`);
  console.log(`       ${D}every sequence terminates, fatals are never retried, timeouts are${N}`);
  console.log(`       ${D}bounded, and nextStep always answers (${res.actions.join(', ')})${N}`);
}

console.log();
if (failed) { console.log(`${R}${failed} resilience failure(s).${N}`); process.exit(1); }
const total = doc.classify.length + doc.plan.length + doc.nextStep.length;
console.log(`${G}Resilience holds: ${total} case(s) and 5 properties.${N}`);
NODE

    # THE PORTS. The same cases.json, so three implementations are held to one
    # definition of correct rather than three. Skipped rather than failed where
    # the toolchain is absent - a gate that cannot run must say it did not run
    # rather than pass quietly.
    echo
    echo -e "${DIM}contracts/resilience: the same cases, Swift port.${NC}"
    if command -v swiftc >/dev/null 2>&1; then
        local sout="$BUILD/resilience-swift"
        mkdir -p "$sout"
        if swiftc -O -o "$sout/RetryPolicyCases" \
                "$BASE_DIR/src/apple/KissPlayerKit/RetryPolicy.swift" \
                "$BASE_DIR/contracts/resilience/RetryPolicyCases.swift" 2>/dev/null; then
            "$sout/RetryPolicyCases" "$BASE_DIR/contracts/resilience/cases.json" || return 1
        else
            echo -e "${RED}  the Swift port does not compile.${NC}"
            return 1
        fi
    else
        echo -e "${YELLOW}  no swiftc; the Swift port is unchecked on this machine.${NC}"
    fi

    echo
    echo -e "${DIM}contracts/resilience: the same cases, Java port.${NC}"
    local jdk="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    [ -d "$jdk" ] || jdk="${JAVA_HOME:-}"
    if [ -n "$jdk" ] && [ -x "$jdk/bin/javac" ]; then
        local jout="$BUILD/resilience-java"
        mkdir -p "$jout"
        if "$jdk/bin/javac" -d "$jout" \
                "$BASE_DIR/contracts/JsonFixture.java" \
                "$BASE_DIR/src/exoplayer/com/kissplayer/player/RetryPolicy.java" \
                "$BASE_DIR/contracts/resilience/RetryPolicyCases.java" 2>/dev/null; then
            "$jdk/bin/java" -cp "$jout" RetryPolicyCases \
                "$BASE_DIR/contracts/resilience/cases.json" || return 1
        else
            echo -e "${RED}  the Java port does not compile.${NC}"
            return 1
        fi
    else
        echo -e "${YELLOW}  no JDK; the Java port is unchecked on this machine.${NC}"
    fi

    echo
    echo -e "${DIM}contracts/resilience: the same cases, BrightScript port.${NC}"
    # Same shape as the device-profile gate, and enabled by the same thing: an
    # off-Roku interpreter, used where present and skipped with a message where
    # not. Never installed from the network by a test run.
    local brs="${KISS_BRS:-}"
    [ -n "$brs" ] || brs=$(command -v brs 2>/dev/null)
    if [ -n "$brs" ] && [ -x "$brs" ]; then
        local bout="$BUILD/resilience-brs"
        rm -rf "$bout"; mkdir -p "$bout"
        cp "$BASE_DIR/src/roku/KissRetryPolicy.brs" \
           "$BASE_DIR/contracts/resilience/retry-cases.brs" \
           "$BASE_DIR/contracts/resilience/cases.json" "$bout/" || return 1
        ( cd "$bout" && "$brs" KissRetryPolicy.brs retry-cases.brs ) | tee "$bout/out.txt"
        grep -q "The BrightScript port holds" "$bout/out.txt" || {
            echo -e "${RED}  the BrightScript port did not pass.${NC}"
            return 1
        }
    else
        echo -e "${YELLOW}  no BrightScript interpreter; the Roku port is unchecked here.${NC}"
        echo -e "${DIM}  npm i -g brs    (or KISS_BRS=/path/to/brs)${NC}"
    fi

}

check_secrets() {
    echo -e "${GREEN}Secrets${NC}"
    echo -e "${DIM}The non-negotiable: no secrets, ever - not even a 'public'${NC}"
    echo -e "${DIM}vendor test token. And a device's LAN address is not${NC}"
    echo -e "${DIM}documentation either.${NC}"
    echo
    command -v python3 >/dev/null 2>&1 || {
        echo -e "${RED}python3 is not on PATH; cannot scan.${NC}"
        return 1
    }
    ( cd "$BASE_DIR" && python3 - <<'PYS'
import re, subprocess, sys

# WHAT A GATE CAN AND CANNOT DO. This finds the SHAPES of credentials, which
# is the class of mistake that actually happens - a key pasted into a doc, a
# token left in an example, a TV's address in a report. It cannot find a
# secret that looks like ordinary prose, so it is a floor rather than a
# guarantee, and the rule in CLAUDE.md is still the thing that matters.
#
# Scans TRACKED FILES ONLY. An untracked local-config.js is the supported way
# to hold a real key, and flagging it would teach people to ignore this.
PATTERNS = [
    (r'AKIA[0-9A-Z]{16}',                         'an AWS access key id'),
    (r'ASIA[0-9A-Z]{16}',                         'an AWS temporary key id'),
    (r'aws_secret_access_key\s*[:=]',             'an AWS secret'),
    (r'-----BEGIN [A-Z ]*PRIVATE KEY-----',       'a private key'),
    (r'ssh-rsa AAAA[0-9A-Za-z+/]{20,}',           'an ssh public key'),
    (r'gh[pousr]_[A-Za-z0-9]{20,}',               'a GitHub token'),
    (r'github_pat_[A-Za-z0-9_]{20,}',             'a GitHub fine-grained token'),
    (r'xox[baprs]-[A-Za-z0-9-]{10,}',             'a Slack token'),
    (r'sk-[A-Za-z0-9]{20,}',                      'an OpenAI-shaped key'),
    (r'sk_live_[A-Za-z0-9]{20,}',                 'a Stripe live key'),
    (r'AIza[0-9A-Za-z_-]{30,}',                   'a Google API key'),
    (r'ya29\.[0-9A-Za-z_-]{20,}',                 'a Google OAuth token'),
    (r'eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}', 'a JWT'),
    (r'otn_[A-Za-z0-9]{8,}',                      'an OTNet API key'),
    # Split so the pattern list does not match itself - the first thing this
    # gate found was its own source, which is funny once.
    (r'Key-Pair-' + r'Id=',                       'a CloudFront signed url'),
    (r'[?&](token|key|apikey|api_key|access_token|auth|sig|signature)=[A-Za-z0-9._%-]{8,}',
                                                  'a credential in a query string'),
    # An assigned LITERAL only: the quote has to follow the separator
    # immediately, and the value may not contain an interpolation. So
    #   password = "hunter2"        fires        not-a-secret: this comment is the gate's own worked example, and it firing on itself is the marker below doing its job
    #   password: "$author_pw"      does not - that is the correct shape, and
    #                               build.sh uses it for the Tizen author key
    #   "password:" { send "..." }  does not - a prompt, not an assignment,
    #                               which is a real blind spot of shape
    #                               matching and why the note below says so
    (r'(?i)(passphrase|password|passwd)["\']?\s*[:=]\s*["\'][A-Za-z0-9._/+-]{6,}["\']',
                                                  'an assigned password'),

    # A DEVICE ADDRESS IS NOT DOCUMENTATION. It says which network the
    # maintainer was on and which box answered, and it is useless to anybody
    # else - 192.0.2.0/24 is the range reserved for exactly this (RFC 5737)
    # and every example in this repo uses it.
    (r'\b192\.168\.\d{1,3}\.\d{1,3}\b',           'a private LAN address'),
    (r'\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b',        'a private LAN address'),
    (r'\b172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b', 'a private LAN address'),
]

# Loopback is not a LAN address: it names this machine and travels nowhere.
# 192.0.2.0/24, 198.51.100.0/24 and 203.0.113.0/24 are the ranges RFC 5737
# reserves for documentation, and every example in this repo uses them.
ALLOW = re.compile(r'127\.0\.0\.1|0\.0\.0\.0|::1|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.')

# AN EXEMPTION IS A COMMENT, NOT A HOLE IN THE PATTERN LIST. A line ending
# `not-a-secret: <why>` is skipped and COUNTED, so every exception is visible
# in the gate's own output and has to carry a reason somebody can argue with.
# Removing a pattern instead would make the next exception invisible.
EXEMPT = re.compile(r'not-a-secret:\s*\S')

files = subprocess.run(['git', 'ls-files', '-z'], capture_output=True, text=True)
hits = []
exempted = []
scanned = 0

for path in files.stdout.split('\0'):
    if not path:
        continue
    try:
        with open(path, 'rb') as fh:
            raw = fh.read()
    except OSError:
        continue
    if b'\0' in raw[:8192]:
        continue                      # binary: an icon has no secrets in it
    scanned += 1
    text = raw.decode('utf-8', 'replace')
    for n, line in enumerate(text.split('\n'), 1):
        if ALLOW.search(line):
            continue
        for pat, what in PATTERNS:
            if not re.search(pat, line):
                continue
            # MATCHED FIRST, EXEMPTED SECOND. Testing the marker before the
            # patterns made the gate report its own documentation as an
            # exemption, which is a count nobody can read: an exemption is
            # only worth listing when something would otherwise have fired.
            if EXEMPT.search(line):
                exempted.append((path, n, what, line.strip()[:110]))
            else:
                hits.append((path, n, what, line.strip()[:110]))
            break

G, R, D, N = '\033[0;32m', '\033[0;31m', '\033[2m', '\033[0m'
for path, n, what, line in hits:
    print('  %sFAIL%s %s:%d looks like %s' % (R, N, path, n, what))
    print('       %s%s%s' % (D, line, N))

for path, n, what, line in exempted:
    print('  %sexempt%s %s:%d would read as %s' % (G, N, path, n, what))
    print('       %s%s%s' % (D, line, N))

print()
if hits:
    print('%s%d possible secret(s) in tracked files.%s' % (R, len(hits), N))
    sys.exit(1)
print('%sNo secret shapes in %d tracked text file(s)%s' % (G, scanned, N)
      + ('%s, %d exempted above.%s' % (G, len(exempted), N) if exempted else '.'))
print('%sA shape check is a floor, not a guarantee: a secret that reads like%s' % (D, N))
print('%sprose still gets through, and the rule in CLAUDE.md is what matters.%s' % (D, N))
PYS
    )
}

validate_reports() {
    echo -e "${GREEN}Validating committed reports against the probe contract${NC}"
    SCHEMA="$BASE_DIR/contracts/probe-contract/probe-report.schema.json" REPORTS="$PLAT/reports" python3 - <<'PYV'
import json, os, sys, glob

schema = json.load(open(os.environ['SCHEMA']))
reports = sorted(glob.glob(os.path.join(os.environ['REPORTS'], '*.json')))
bad = 0

# Deliberately not a full JSON Schema implementation. The rules that actually
# protect us are few and specific, and a dependency-free check that enforces
# those beats pulling in a validator to enforce all of them.
for path in reports:
    name = os.path.basename(path)
    try:
        r = json.load(open(path))
    except Exception as e:
        print('  \033[0;31mFAIL\033[0m %s: not JSON (%s)' % (name, e)); bad += 1; continue

    problems = []
    if r.get('schema') != 'kiss-probe/2':
        problems.append('schema is %r, expected kiss-probe/2' % r.get('schema'))
    dev = r.get('device') or {}
    if not dev.get('platform'): problems.append('device.platform missing')
    if dev.get('stack') not in ('mse', 'avplayer', 'exoplayer'):
        problems.append('device.stack is %r' % dev.get('stack'))

    # The sanitisation rule, mechanically enforced. A query string is where a
    # session token lives, and these files are committed to a public repo.
    for probe in (r.get('streamProbes') or []):
        u = probe.get('url') or ''
        if '?' in u:
            problems.append('streamProbes url has a query string: %s' % u[:60])
    blob = json.dumps(r)
    for pattern, label in (('otn_', 'API key'), ('eyJ', 'JWT'), ('"kids"', 'key ids')):
        if pattern in blob:
            problems.append('contains %s' % label)

    if problems:
        bad += 1
        print('  \033[0;31mFAIL\033[0m %s' % name)
        for p in problems: print('         %s' % p)
    else:
        print('  \033[0;32mOK  \033[0m %s  (%s/%s)' % (name, dev.get('platform'), dev.get('stack')))

print()
if bad:
    print('\033[0;31m%d report(s) failed.\033[0m' % bad); sys.exit(1)
print('\033[0;32mAll %d report(s) valid.\033[0m' % len(reports))
PYV
}

build_vega() {
    # Amazon Vega, the new Fire TV OS. Linux and React Native, not Android:
    # no APK, no `am start`, and `getprop` does not exist. What it does have
    # is a WebView, so the harness runs there unchanged and this is a thin
    # wrapper around it rather than a fourth client.
    #
    # It is a PACKAGED app, like the LG .ipk and the Tizen .wgt, not a URL
    # pushed at a browser. That matters for more than tidiness: a browser
    # target served over http is not a secure context, so it has no EME at
    # all. See platforms/SUPPORT.md.
    local out="$PLAT/vega"
    command -v kepler >/dev/null 2>&1 || export PATH="$HOME/vega/bin:$PATH"
    command -v kepler >/dev/null 2>&1 || {
        echo -e "${RED}The Vega CLI is not on PATH.${NC}"
        echo "  Expected ~/vega/bin/kepler. Install the Vega SDK, then retry."
        return 1
    }
    [ -d "$out/node_modules" ] || {
        echo -e "${YELLOW}Installing app dependencies (first run only)...${NC}"
        ( cd "$out" && npm install ) >/dev/null 2>&1 || {
            echo -e "${RED}npm install failed in $out${NC}"; return 1; }
    }

    # BUNDLE the harness. Vega is the one target that cannot be served over
    # the LAN: its WebView refuses cleartext http outright
    # (net::ERR_CLEARTEXT_NOT_PERMITTED), so the document never arrives.
    #
    # Serving it was tried first and looked like it worked - the app launched,
    # rendered, and reported a completed page load - because onLoad fires on
    # the error page. The access log on the harness server is what settled it:
    # zero requests from the device, while a wget from the device shell to the
    # same URL succeeded. The network was always fine. See the comment at the
    # top of platforms/vega/src/App.tsx.
    #
    # Bundling costs the ad test: MEDIA must be https too, which rules out the
    # http-only xlink ad-period stream. It buys nothing back. file:// is a
    # secure context in Chromium, so the EME interface is present here where
    # an http browser target has none - but on this device it is an interface
    # with no CDM behind it, and createMediaKeys() refuses every key system.
    # So Vega measures codecs, MSE and clear playback, and nothing else.
    local assets="$out/assets"
    stage "$assets" || return 1
    echo -e "${DIM}  harness bundled into the package at /pkg/assets${NC}"

    # Which page the app opens on. The harness home by default; set KISS_START
    # to land straight on something, which is the only way to drive a bundled
    # build without a remote in your hand:
    #   KISS_START='player.html#play=otnet-demo' ./build.sh vega run
    local start="${KISS_START:-index.html}"
    cat > "$out/src/config.ts" <<EOF
// Generated by ./build.sh vega. Do not edit.
// Bundled, not served: see build_vega in build.sh and the comment at the top
// of App.tsx. Vega's WebView refuses cleartext http, so a LAN URL here loads
// nothing while still reporting a completed load.
export const HARNESS_URL = 'file:///pkg/assets/${start}';
EOF
    echo -e "${DIM}  opening on ${start}${NC}"

    echo -e "${YELLOW}Building the Vega package...${NC}"
    ( cd "$out" && npx react-native build-vega --build-type Release ) 2>&1 | tail -6

    # aarch64, and do NOT ask the device.
    #
    # A build emits armv7, aarch64 and x86_64. A Fire TV stick is aarch64 and
    # x86_64 is the virtual device. Two sources lie about this:
    #
    #   - `uname -m` on the stick reports `armv7l`. Trusting it installed the
    #     armv7 package, which LOADS AND RUNS - so nothing looks wrong - and
    #     that is what produced the "Vega has no CDM" finding here:
    #     createMediaKeys() rejected for every key system, including
    #     clearkey, on an architecture mismatch rather than a missing CDM.
    #   - Amazon's own "Build an app" page calls armv7 the Fire TV Stick and
    #     aarch64 the virtual device. It has it backwards.
    #
    # Settled by the Appstore: an aarch64 .vpkg pre-selects all three Vega
    # devices - AFTCA002, AFTCL001, AFTCR001 - and aarch64 is what runs on the
    # AFTCA002 in this office. Same conclusion as Audibase's tv/vega, which
    # also hardcodes it.
    local arch pkg
    arch="${KISS_VEGA_ARCH:-aarch64}"
    echo -e "${DIM}  installing the ${arch} package${NC}"
    pkg=$(find "$out/build/${arch}-release" -name "*.vpkg" 2>/dev/null | head -1)
    [ -n "$pkg" ] || pkg=$(find "$out" -name "*${arch}*.vpkg" 2>/dev/null | head -1)
    [ -n "$pkg" ] || { echo -e "${RED}No .vpkg produced.${NC}"; return 1; }
    banner "Amazon Vega package" "$pkg"

    $RUN || return 0

    echo -e "${YELLOW}Installing and launching...${NC}"
    ( cd "$out" && kepler run-app "$pkg" ) 2>&1 | tail -6
}

build_browser_target() {
    local label="$1" hint="$2"
    local out="$BUILD/web"
    stage "$out" || return 1
    local url; url=$(serve_bg "$out")
    banner "$label" "$url" "" "$hint"
}

build_androidtv() {
    local out="$BUILD/web"
    stage "$out" || return 1
    local url; url=$(serve_bg "$out")
    banner "Android TV / Fire TV" "$url"

    $RUN || { echo "Open that URL in the TV's browser, or re-run with 'run' to push it via adb."; return 0; }

    command -v adb >/dev/null 2>&1 || { echo -e "${RED}adb not on PATH.${NC}"; return 1; }
    local dev="${ADB_DEVICE:-${KISS_ADB_DEVICE:-}}"
    if [ -z "$dev" ]; then
        dev=$(adb devices | awk '/\tdevice$/ {print $1; exit}')
    fi
    [ -n "$dev" ] || {
        echo -e "${RED}No adb device.${NC}  adb connect <tv-ip>:5555"
        return 1
    }
    echo -e "${YELLOW}Device: $dev${NC}"
    adb -s "$dev" shell am start -a android.intent.action.VIEW -d "$url" >/dev/null 2>&1 || {
        echo -e "${RED}adb could not start an activity for that URL.${NC}"
        return 1
    }

    # Verify rather than announce. `am start` succeeds whenever something
    # claims the intent, which tells you nothing about whether a page was
    # ever fetched -- a Fire TV with its display off focuses the browser and
    # requests nothing. Watch the access log for the device's own address.
    local ip="${dev%%:*}"
    local i=0
    echo -e "${DIM}Waiting for the device to request the page...${NC}"
    while [ $i -lt 15 ]; do
        if grep -q "^$ip " "$BUILD/serve.log" 2>/dev/null; then
            echo -e "${GREEN}The device fetched the harness. Watch the collector.${NC}"
            return 0
        fi
        sleep 1
        i=$((i + 1))
    done

    echo -e "${YELLOW}Nothing was requested from $ip in 15s.${NC}"
    echo "  The intent started, so a browser is installed and took it. The"
    echo "  usual cause is the television being off: the activity focuses but"
    echo "  never loads. Check the set is awake, then:"
    echo "    adb -s $dev shell am start -a android.intent.action.VIEW -d '$url'"
    echo -e "${DIM}  Logs: adb -s $dev logcat | grep -i chromium${NC}"
}

# ---------------------------------------------------------------------------
build_androidtv() {
    # Android TV. A WebView wrapper, not a browser target, because Android TV
    # ships no browser at all: resolve-activity for a http URL returns
    # FrameworkPackageStubs$BrowserStub. Same arrangement as vega, and the
    # same one OTNet's own Android TV app uses.
    #
    # The harness is served from https://appassets.androidplatform.net/ inside
    # the APK, which is a secure context, so unlike the Fire TV and Vega rows
    # this target can have a CDM. The cost is that media must be https too.
    local out="$PLAT/androidtv"
    local jdk="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    [ -d "$jdk" ] || jdk="${JAVA_HOME:-}"
    [ -n "$jdk" ] && [ -d "$jdk" ] || {
        echo -e "${RED}No JDK found.${NC}"
        echo "  Expected Android Studio's bundled one, or JAVA_HOME set."
        return 1
    }
    command -v gradle >/dev/null 2>&1 || {
        echo -e "${RED}gradle is not on PATH.${NC} brew install gradle"
        return 1
    }

    # The harness goes in the APK, key and all, which is why these assets are
    # gitignored exactly like the Vega ones.
    local assets="$out/app/src/main/assets"
    stage "$assets" || return 1

    # The bridge. There is no console on a television and the beacon cannot be
    # used from here - the page is https and the collector is http, so a
    # beacon is blocked as mixed content, which is the price of the secure
    # origin that buys the CDM. local-config.js is the first script both pages
    # load, and index.html/player.html CHAIN to an existing __kissReport
    # rather than replacing it, so installing it here reaches everything.
    cat >> "$assets/local-config.js" <<'BRIDGE'

/* Added by ./build.sh androidtv. Routes the harness's reporting to logcat,
   read with: adb logcat -s KissPlayer */
if (typeof KissHost !== 'undefined') {
  window.__kissReport = function (m) {
    try { KissHost.report(String(m)); } catch (e) {}
  };
  window.__kissReportBlob = function (id, text) {
    var size = 700, total = Math.ceil(text.length / size), i;
    for (i = 0; i < total; i++) {
      try { KissHost.report('blob ' + id + ' ' + i + ' ' + total + ' ' +
            text.substr(i * size, size)); } catch (e) {}
    }
    return total;
  };
}
BRIDGE

    # start_page is generated by build.gradle.kts from KISS_START, for the
    # same reason as exoplayer. Only the page reaches it; the directive
    # after it rides in the kiss-autostart meta that stage() writes.
    [ -n "${KISS_START:-}" ] && echo -e "${DIM}  opening on ${KISS_START%%[#?]*}${NC}"

    echo -e "${YELLOW}Building the APK...${NC}"
    ( cd "$out" && JAVA_HOME="$jdk" gradle --quiet assembleDebug ) || {
        echo -e "${RED}Gradle build failed.${NC}"; return 1; }

    local apk="$out/app/build/outputs/apk/debug/app-debug.apk"
    [ -f "$apk" ] || { echo -e "${RED}No APK produced.${NC}"; return 1; }
    banner "Android TV APK" "$apk"

    $RUN || return 0

    local dev="${ADB_DEVICE:-${KISS_ANDROID_DEVICE:-${KISS_ADB_DEVICE:-}}}"
    if [ -z "$dev" ]; then
        dev=$(adb devices | awk '/\tdevice$/ {print $1; exit}')
    fi
    [ -n "$dev" ] || {
        echo -e "${RED}No Android device attached.${NC}"
        echo "  adb connect <address>:5555, or pass --device=<addr>:5555."
        return 1
    }
    echo -e "${YELLOW}Installing on ${dev}...${NC}"
    adb -s "$dev" install -r "$apk" >/dev/null 2>&1 || {
        echo -e "${RED}Install failed.${NC}"; return 1; }
    # Force-stop first. `am start` on an already-running app just
    # foregrounds it, so onCreate never runs again and a reinstall
    # appears to have changed nothing - which wasted a run here and
    # contaminated one on Tizen before that.
    adb -s "$dev" shell am force-stop com.kissplayer.probe >/dev/null 2>&1
    adb -s "$dev" shell am start -n com.kissplayer.probe/.MainActivity >/dev/null 2>&1 \
        && echo -e "${GREEN}Launched on ${dev}.${NC}" \
        || { echo -e "${RED}Launch failed.${NC}"; return 1; }
    echo "  Logs:  adb -s $dev logcat -s KissPlayer"
}

# ---------------------------------------------------------------------------
build_exoplayer() {
    # The third stack. ExoPlayer parses DASH itself and decodes to its own
    # surface, so nothing here touches the MSE loader, a WebView, or a CDM
    # inside one - which is the point, because both Amazon devices fail
    # inside Amazon's Chromium fork rather than in their hardware.
    local out="$PLAT/exoplayer"
    local jdk="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    [ -d "$jdk" ] || jdk="${JAVA_HOME:-}"
    [ -n "$jdk" ] && [ -d "$jdk" ] || {
        echo -e "${RED}No JDK found.${NC}"
        echo "  Expected Android Studio's bundled one, or JAVA_HOME set."
        return 1
    }
    command -v gradle >/dev/null 2>&1 || {
        echo -e "${RED}gradle is not on PATH.${NC} brew install gradle"
        return 1
    }

    # This client needs only the OTNet key, not the whole harness. It is read
    # from the same single source every other target uses, and the staged
    # copy is gitignored because it carries a real one.
    local assets="$out/app/src/main/assets"
    mkdir -p "$assets"
    # One catalogue, every platform. Copied rather than re-typed, the same
    # way streams.json is. contracts/demo-layout.
    cp "$PLAT/demo-items.json" "$assets/demo-items.json" || return 1
    cp "$PLAT/streams.json" "$assets/streams.json" || return 1
    if [ -f "$PLAT/harness/local-config.js" ]; then
        python3 - "$PLAT/harness/local-config.js" "$assets/local-config.json" <<'PYEOF'
import io, re, sys, json
src = io.open(sys.argv[1], encoding='utf-8').read()
def pick(name):
    m = re.search(name + r"\s*:\s*'([^']*)'", src)
    return m.group(1) if m else None
json.dump({'apiKey': pick('apiKey'), 'baseUrl': pick('baseUrl') or 'https://otnet.io',
           'contentId': pick('contentId')},
          io.open(sys.argv[2], 'w', encoding='utf-8'), indent=2)
PYEOF
        echo -e "${DIM}  carried the OTNet key across from local-config.js (gitignored)${NC}"
    else
        echo '{ "apiKey": null }' > "$assets/local-config.json"
        echo -e "${YELLOW}  no local-config.js, so there is no OTNet key to use.${NC}"
    fi

    # beacon_url, stream_url and content_id are GENERATED by
    # build.gradle.kts from KISS_BEACON / KISS_STREAM_URL / KISS_CONTENT_ID.
    # They used to be sed'd into the committed strings.xml, which made
    # whatever was last run the default in git - a LAN address went in that
    # way once and a test stream url twice. Nothing in the tree to leak now.
    [ -n "${KISS_STREAM_URL:-}" ] && echo -e "${DIM}  direct stream, no mint${NC}"
    [ -n "${KISS_CONTENT_ID:-}" ] && echo -e "${DIM}  content id ${KISS_CONTENT_ID}${NC}"

    echo -e "${YELLOW}Building the APK...${NC}"
    ( cd "$out" && JAVA_HOME="$jdk" gradle --quiet assembleDebug ) || {
        echo -e "${RED}Gradle build failed.${NC}"; return 1; }

    local apk="$out/app/build/outputs/apk/debug/app-debug.apk"
    [ -f "$apk" ] || { echo -e "${RED}No APK produced.${NC}"; return 1; }
    banner "ExoPlayer APK" "$apk"

    $RUN || return 0

    local dev="${ADB_DEVICE:-${KISS_ANDROID_DEVICE:-${KISS_ADB_DEVICE:-}}}"
    [ -n "$dev" ] || dev=$(adb devices | awk '/\tdevice$/ {print $1; exit}')
    [ -n "$dev" ] || {
        echo -e "${RED}No Android device attached.${NC}"
        echo "  adb connect <address>:5555, or pass --device=<addr>:5555."
        return 1
    }
    # Say which, every time. With three boxes on the bench, "it installed"
    # and "it installed where you meant" are different statements.
    echo -e "${DIM}  device: $dev${NC}"
    # A sleeping television reports a zero-size window while still being the
    # resumed activity, which reads as a decoder fault. Wake it first.
    adb -s "$dev" shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1
    echo -e "${YELLOW}Installing on ${dev}...${NC}"
    adb -s "$dev" install -r "$apk" >/dev/null 2>&1 || {
        echo -e "${RED}Install failed.${NC}"; return 1; }
    # Force-stop first. `am start` on an already-running app just
    # foregrounds it, so onCreate never runs again and a reinstall
    # appears to have changed nothing - which wasted a run here and
    # contaminated one on Tizen before that.
    adb -s "$dev" shell am force-stop com.kissplayer.exo >/dev/null 2>&1
    adb -s "$dev" shell am start -n com.kissplayer.exo/.MainActivity >/dev/null 2>&1 \
        && echo -e "${GREEN}Launched on ${dev}.${NC}" \
        || { echo -e "${RED}Launch failed.${NC}"; return 1; }
    echo "  Logs:  adb -s $dev logcat -s KissExo"
}

# ---------------------------------------------------------------------------
build_roku() {
    # Roku. The fourth stack and the second genuine PORT: BrightScript and
    # SceneGraph, no JavaScript, no MSE, no WebView. Its Video node parses
    # DASH and does Widevine itself, so there is no loader here at all.
    #
    # Sideloading is an HTTP POST of a zip to the device's dev web server,
    # with digest auth. Developer Mode has to be on: Home x3, Up x2, Right,
    # Left, Right, Left, Right on the remote, then set a password.
    local out="$PLAT/roku"
    local build="$BUILD/roku"
    rm -rf "$build"; mkdir -p "$build"

    cp -R "$out/source" "$out/components" "$out/images" "$out/manifest" "$build/" || return 1
    # The player, from src/roku, staged into source/ beside the channel's own
    # BrightScript. Shared, never duplicated into the channel.
    cp "$BASE_DIR/src/roku/"*.brs "$build/source/" || return 1
    # The player's own SceneGraph components go into components/, not
    # source/: a component's script is resolved relative to where its XML
    # says it is, and a SceneGraph component's namespace does not include
    # pkg:/source at all.
    cp "$BASE_DIR/src/roku/components/"* "$build/components/" || return 1
    # One catalogue, every platform. contracts/demo-layout.
    cp "$PLAT/demo-items.json" "$PLAT/streams.json" "$build/" || return 1
    # The conformance cases, staged so the device can run them.
    # ./build.sh conformance checks the JavaScript and the Java ports with
    # node; BrightScript has no runner on a Mac, so instead of trusting the
    # port the channel runs the same cases at startup and prints the result.
    cp "$BASE_DIR/contracts/thumbnail-scrubbing/cases.json" "$build/" || return 1
    # And the badge's wording, for the same reason: node and a JDK check the
    # JavaScript and Java ports, and BrightScript has no runner on a Mac, so
    # the channel checks itself at start-up. contracts/demo-layout.
    cp "$BASE_DIR/contracts/demo-layout/badge-cases.json" "$build/" || return 1

    # The OTNet key, from the one source every target reads. Staged, never
    # committed - platforms/build is gitignored.
    if [ -f "$PLAT/harness/local-config.js" ]; then
        python3 - "$PLAT/harness/local-config.js" "$build/local-config.json" <<'PYEOF'
import io, re, sys, json
src = io.open(sys.argv[1], encoding='utf-8').read()
def pick(name):
    m = re.search(name + r"\s*:\s*'([^']*)'", src)
    return m.group(1) if m else None
json.dump({'apiKey': pick('apiKey'), 'baseUrl': pick('baseUrl') or 'https://otnet.io',
           'contentId': pick('contentId')},
          io.open(sys.argv[2], 'w', encoding='utf-8'), indent=2)
PYEOF
        echo -e "${DIM}  carried the OTNet key across from local-config.js${NC}"
    else
        echo '{ "apiKey": null }' > "$build/local-config.json"
        echo -e "${YELLOW}  no local-config.js, so there is no OTNet key to use.${NC}"
    fi

    [ -n "${KISS_CONTENT_ID:-}" ] && python3 - "$build/local-config.json" "$KISS_CONTENT_ID" <<'PYEOF'
import io, json, sys
p = sys.argv[1]
d = json.load(io.open(p, encoding='utf-8'))
d['contentId'] = sys.argv[2]
json.dump(d, io.open(p, 'w', encoding='utf-8'), indent=2)
PYEOF

    local zip="$BUILD/kissplayer-roku.zip"
    rm -f "$zip"
    ( cd "$build" && zip -qr "$zip" . ) || {
        echo -e "${RED}zip failed.${NC}"; return 1; }
    banner "Roku channel" "$zip"

    $RUN || return 0

    local host="${KISS_ROKU_HOST:-}"
    if [ -z "$host" ]; then
        echo -e "${YELLOW}Looking for a Roku on the LAN (port 8060)...${NC}"
        mkdir -p "$BUILD"; rm -f "$BUILD/.roku-scan"
        local baseip i
        baseip=$(lan_ip | cut -d. -f1-3)
        for i in $(seq 1 254); do
            ( timeout 1 bash -c "echo >/dev/tcp/$baseip.$i/8060" 2>/dev/null \
              && echo "$baseip.$i" >> "$BUILD/.roku-scan" ) &
        done
        wait
        host=$(head -1 "$BUILD/.roku-scan" 2>/dev/null)
        rm -f "$BUILD/.roku-scan"
    fi
    [ -n "$host" ] || {
        echo -e "${RED}No Roku answering on 8060.${NC}"
        echo "  Set KISS_ROKU_HOST, or check the box is on this network."
        return 1
    }
    echo -e "${DIM}  found a Roku at ${host}${NC}"

    # The dev web server password. A device credential, so it comes from the
    # environment and is never written to a file here, never echoed, and
    # never committed - the same rule as every other passphrase in this repo.
    local pw="${KISS_ROKU_PASSWORD:-}"
    [ -n "$pw" ] || {
        echo -e "${RED}KISS_ROKU_PASSWORD is not set.${NC}"
        echo "  It is the password you chose when enabling Developer Mode."
        echo "  Pass it for one command rather than exporting it:"
        echo "    KISS_ROKU_PASSWORD=... ./build.sh roku run"
        return 1
    }

    echo -e "${YELLOW}Sideloading to ${host}...${NC}"
    local reply
    reply=$(curl -s --max-time 90 --digest -u "rokudev:$pw" \
        -F "mysubmit=Install" -F "archive=@$zip" -F "passwd=" \
        "http://$host/plugin_install" 2>&1)

    if echo "$reply" | grep -qi "Identical to previous version\|Install Success\|Application Received"; then
        echo -e "${GREEN}Installed.${NC}"
        echo "  Logs:  telnet $host 8085"
    else
        echo -e "${RED}Sideload failed.${NC}"
        # Roku answers in HTML; the useful line is the error field.
        echo "$reply" | sed -n 's/.*<font color="red">\([^<]*\).*/  \1/p' | head -3
        echo "$reply" | grep -oiE "Failed[^<]{0,80}" | head -2
        return 1
    fi
}

build_serve() {
    local out="$BUILD/web"
    stage "$out" || return 1
    local url; url=$(serve_bg "$out")
    banner "Harness served (plain http, so the xlink ad period resolves)" \
           "$url" "" \
           "Stop: kill \$(cat platforms/build/serve.pid)"
}

build_collect() {
    mkdir -p "$PLAT/reports"
    local ip; ip=$(lan_ip)

    # Check the port before binding. A Python traceback for "address already
    # in use" is noise that hides a one-line problem, and the holder is often
    # something you want left alone rather than killed.
    if lsof -ti "tcp:$COLLECT_PORT" >/dev/null 2>&1; then
        local holder
        holder=$(lsof -i "tcp:$COLLECT_PORT" -sTCP:LISTEN 2>/dev/null | awk 'NR==2 {print $1" (pid "$2")"}')
        echo -e "${RED}Port $COLLECT_PORT is already in use${NC}${holder:+ by $holder}."
        echo ""
        echo "  Use another port — the beacon must match:"
        echo "    KISS_COLLECT_PORT=$((COLLECT_PORT + 1)) ./build.sh collect"
        echo "    KISS_BEACON=http://$ip:$((COLLECT_PORT + 1))/ ./build.sh lg run"
        echo ""
        echo "  Or free it, once you know what it is:"
        echo "    lsof -i tcp:$COLLECT_PORT"
        return 1
    fi
    banner "Collector + beacon listener" "http://$ip:$COLLECT_PORT/" "" \
           "Build with the beacon so a TV with no console can speak:" \
           "  KISS_BEACON=http://$ip:$COLLECT_PORT/ ./build.sh tizen run" \
           "" \
           "Log lines print here live. Reports land in platforms/reports/." \
           "Ctrl-C to stop."
    REPORT_DIR="$PLAT/reports" PORT="$COLLECT_PORT" python3 - <<'PY'
import json, os, datetime, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs

OUT = os.environ['REPORT_DIR']
# 1x1 transparent GIF. An image response needs no CORS and the page reads
# nothing from it, which is why this path works from a file:// widget on a
# 2016 engine where an XHR POST does not.
GIF = bytes([
    0x47,0x49,0x46,0x38,0x39,0x61,0x01,0x00,0x01,0x00,0x80,0x00,0x00,
    0x00,0x00,0x00,0xff,0xff,0xff,0x21,0xf9,0x04,0x01,0x00,0x00,0x00,
    0x00,0x2c,0x00,0x00,0x00,0x00,0x01,0x00,0x01,0x00,0x00,0x02,0x02,
    0x44,0x01,0x00,0x3b])

blobs = {}   # id -> {total, parts{index: text}}
C = {'g': '\033[0;32m', 'y': '\033[1;33m', 'r': '\033[0;31m', 'd': '\033[2m', 'n': '\033[0m'}


def identify(data):
    """Pull platform/stack out of either report shape.

    kiss-probe/2 puts them in `device`; the original web reports put a
    platform object inside `capabilities`. The collector takes both because
    it is the one component every probe on every stack has to talk to, and a
    naming convention is not worth a migration.
    """
    dev = data.get('device') or {}
    if dev.get('platform'):
        return {
            'name': dev.get('platform'),
            'version': dev.get('osVersion') or '',
            'model': dev.get('model') or '',
            'engine': dev.get('engine') or '',
            'stack': dev.get('stack') or '',
        }
    plat = (data.get('capabilities') or {}).get('platform') or {}
    return {
        'name': plat.get('name') or 'device',
        'version': plat.get('version') or '',
        'model': plat.get('model') or '',
        'engine': plat.get('engine') or '',
        'stack': 'mse',
    }


def save(data, how):
    plat = identify(data)
    name = '-'.join(str(x) for x in [
        plat.get('name', 'device'), plat.get('version', ''), plat.get('model', '')
    ] if x).replace(' ', '_').replace('/', '_').replace(':', '_')
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    path = os.path.join(OUT, f'{stamp}-{name}.json')
    with open(path, 'w') as f:
        json.dump(data, f, indent=2)

    caps = data.get('capabilities') or {}
    t1 = caps.get('tier1Presence') or {}
    t3 = caps.get('tier3Behaviour') or {}
    conf = data.get('conformance') or []
    print(f'\n{C["g"]}REPORT SAVED{C["n"]} {os.path.basename(path)}  ({how})')
    print(f'  platform        {plat.get("name")} {plat.get("version") or ""} {plat.get("model") or ""}'
          + (f'  [{plat["stack"]}]' if plat.get('stack') else ''))
    if plat.get('engine'):
        print(f'  engine          {plat["engine"]}')
    # MSE lines only where there is an MSE. An avplayer or exoplayer report
    # has nothing to say here, and printing "None" would read as a failure.
    if t1 or t3:
        print(f'  MSE             {t1.get("mse")}   streaming body {t1.get("streamingResponses")}')
        print(f'  changeType      present={t3.get("changeTypePresent")} callable={t3.get("changeTypeCallable")}'
              + (f'  {t3.get("changeTypeError")}' if t3.get('changeTypeError') else ''))
    codecs = caps.get('codecs') or []
    if codecs:
        yes = sum(1 for c in codecs if c.get('supported') is True)
        print(f'  codecs          {yes}/{len(codecs)} playable')
    for t in conf:
        mark = C['g'] + 'pass' + C['n'] if t.get('pass') else C['r'] + 'FAIL' + C['n']
        print(f'  {mark} {t.get("name")}')
        if t.get('detail'):
            print(f'       {C["d"]}{t["detail"]}{C["n"]}')
    for s in (data.get('streamProbes') or []):
        bits = []
        for key, label in (('periods', 'periods'), ('discontinuities', 'disc'),
                           ('segments', 'segs'), ('firstFrameMs', 'firstFrame'),
                           ('playedSeconds', 'played'), ('stalls', 'stalls'),
                           ('droppedFrames', 'dropped')):
            v = s.get(key)
            if v is not None:
                bits.append(f'{label}={v}')
        errs = s.get('errors') or []
        mark = C['r'] + ' ERR' + C['n'] if errs else ''
        print(f'  stream {s.get("id") or s.get("url")}: ' + ' '.join(bits) + mark)
        for e in errs:
            print(f'       {C["d"]}{e}{C["n"]}')
    print()
    sys.stdout.flush()


class H(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def _gif(self):
        self.send_response(200); self._cors()
        self.send_header('Content-Type', 'image/gif')
        self.send_header('Content-Length', str(len(GIF)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        try:
            self.wfile.write(GIF)
        except Exception:
            pass

    def do_GET(self):
        q = parse_qs(urlparse(self.path).query)

        # A chunk of a report, split across image requests.
        if 'blob' in q:
            bid = q['blob'][0]
            i = int(q.get('i', ['0'])[0])
            of = int(q.get('of', ['1'])[0])
            b = blobs.setdefault(bid, {'total': of, 'parts': {}})
            b['parts'][i] = q.get('d', [''])[0]
            got = len(b['parts'])
            print(f'{C["d"]}  blob {bid} {got}/{of}{C["n"]}', end='\r')
            sys.stdout.flush()
            if got == of:
                text = ''.join(b['parts'][k] for k in sorted(b['parts']))
                del blobs[bid]
                try:
                    save(json.loads(text), f'{of} beacon chunks')
                except Exception as e:
                    print(f'\n{C["r"]}  blob {bid} reassembled but is not JSON: {e}{C["n"]}')
            self._gif()
            return

        # A log line.
        if 'm' in q:
            msg = q['m'][0]
            colour = C['r'] if msg.startswith('FAULT') or 'FAIL' in msg else (
                C['y'] if msg.startswith('boot') else C['d'])
            ts = datetime.datetime.now().strftime('%H:%M:%S')
            print(f'{C["d"]}{ts}{C["n"]} {colour}{msg}{C["n"]}')
            sys.stdout.flush()
            self._gif()
            return

        self._gif()

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        body = self.rfile.read(n)
        try:
            data = json.loads(body)
        except Exception as e:
            self.send_response(400); self._cors(); self.end_headers()
            print(f'{C["r"]}  bad JSON on POST: {e}{C["n"]}')
            return
        save(data, 'XHR POST')
        self.send_response(200); self._cors()
        self.send_header('Content-Type', 'application/json'); self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def log_message(self, *a):
        pass


print(f'{C["d"]}listening. Waiting for the television to say something...{C["n"]}')
sys.stdout.flush()
HTTPServer(('0.0.0.0', int(os.environ['PORT'])), H).serve_forever()
PY
}

build_streams() {
    echo -e "${GREEN}Re-verifying platforms/streams.json${NC}"
    echo -e "${DIM}A stale URL is the usual reason a device test fails for no apparent reason.${NC}"
    echo
    STREAMS="$PLAT/streams.json" python3 - <<'PY'
import json, os, re, subprocess, sys

cat = json.load(open(os.environ['STREAMS']))
bad = []

for s in cat['streams']:
    url = s['url']
    r = subprocess.run(
        ['curl', '-s', '-m', '25', '-L', '-w', '\n%{http_code}', url],
        capture_output=True, text=True)
    parts = r.stdout.rsplit('\n', 1)
    body, code = (parts[0], parts[1].strip()) if len(parts) == 2 else ('', '000')

    notes = []
    ok = code == '200'
    if ok:
        periods = len(re.findall(r'<Period', body))
        if 'multi-period' in s['properties']:
            if periods >= 2:
                notes.append(f'{periods} periods OK')
            else:
                ok = False
                notes.append(f'claims multi-period but has {periods}')
        if 'scte35' in s['properties']:
            if re.search(r'scte35|scte-35', body, re.I):
                notes.append('scte35 present')
            else:
                ok = False
                notes.append('claims scte35, none found')
        if 'drm' in s['properties']:
            n = len(re.findall(r'ContentProtection', body))
            notes.append(f'{n} ContentProtection' if n else 'claims drm, none found')
            ok = ok and n > 0
        if s['type'] == 'hls':
            n = len(re.findall(r'EXT-X-STREAM-INF', body))
            notes.append(f'{n} variants' if n else 'no variants')

    mark = '\033[0;32mOK  \033[0m' if ok else '\033[0;31mFAIL\033[0m'
    print(f'{mark} {code}  {s["id"]}')
    if notes:
        print(f'          \033[2m{", ".join(notes)}\033[0m')
    if not ok:
        bad.append(s['id'])

print()
if bad:
    print(f'\033[0;31m{len(bad)} stream(s) need attention: {", ".join(bad)}\033[0m')
    print('Fix the URL or the claimed properties, then update "verified".')
    sys.exit(1)
print(f'\033[0;32mAll {len(cat["streams"])} streams verified.\033[0m')
for g in cat.get('gaps', []):
    print(f'\033[1;33mgap\033[0m {g["id"]}: {g["need"]}')
PY
}

mkdir -p "$BUILD"

case "$TARGET" in
    tizen)      build_tizen ;;
    lg|webos)   build_lg ;;
    vidaa)      build_browser_target "Hisense VIDAA" \
                  "Open that URL in the TV's browser. VIDAA has no sideload path worth using for a test harness." ;;
    hbbtv)      build_browser_target "HbbTV device" \
                  "Point the device's application URL at that address." ;;
    web)        build_browser_target "Desktop / mobile browser" \
                  "Open it on this machine, or on a phone on the same network." ;;
    androidtv|android|firetv|fire) build_androidtv ;;
    appletv|tvos)   build_apple tv ;;
    ios|iphone|ipad) build_apple ios ;;
    vega)           build_vega ;;
    validate-reports) validate_reports ;;
    secrets)        check_secrets ;;
    parity)         check_parity ;;
    api-shape)      check_api_shape ;;
    scheduler)      check_scheduler ;;
    buffer)         check_buffer ;;
    profile)        check_profile ;;
    mediatailor)    check_mediatailor ;;
    abr)            check_abr ;;
    drm-continuity) check_drm_continuity ;;
    resilience)     check_resilience ;;
    catalogue)      check_catalogue ;;
    conformance)    run_conformance ;;
    exoplayer)  build_exoplayer ;;
    roku)       build_roku ;;
    serve)      build_serve ;;
    collect)    build_collect ;;
    streams)    build_streams ;;
    *)          echo -e "${RED}Unknown target: $TARGET${NC}"; usage ;;
esac
