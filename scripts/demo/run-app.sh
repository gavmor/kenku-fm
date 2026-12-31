#!/usr/bin/env bash
# Starts the Kenku FM dev app under Xvfb with an isolated profile and the demo stand-in
# stream host (scripts/demo/standin-server.js on 127.0.0.1:8443). See docs/demo-run.md.
# Run from the repo root.
#
# Two-step safety: KENKU_TABLETOPAUDIO_REFERER_OK=1 makes the app send
# `Referer: https://tabletopaudio.com/` to sounds.tabletopaudio.com, which defeats the real
# CDN's hot-link protection and needs the site owner's permission (docs/tabletopaudio.md).
# It is only acceptable here because --host-resolver-rules sends that hostname to the local
# stand-in (and fails every other *.tabletopaudio.com lookup closed). So:
#   1. run without STANDIN_VERIFIED, and confirm the mapping (see docs/demo-run.md, "probe");
#   2. only then run with STANDIN_VERIFIED=1.
set -euo pipefail
: "${TMPDIR:=/tmp}"
DATA="$TMPDIR/kenku-userdata"
mkdir -p "$DATA"
if [ "${STANDIN_VERIFIED:-0}" = "1" ]; then export KENKU_TABLETOPAUDIO_REFERER_OK=1; fi
exec xvfb-run -a -s "-screen 0 1280x800x24" npx electron-forge start -- \
  --no-sandbox --remote-debugging-port=9222 --user-data-dir="$DATA" \
  --ignore-certificate-errors \
  --host-resolver-rules="MAP sounds.tabletopaudio.com 127.0.0.1:8443, MAP tabletopaudio.com ~NOTFOUND, MAP *.tabletopaudio.com ~NOTFOUND" \
  2>&1 | tee "$TMPDIR/kenku-app.log"
