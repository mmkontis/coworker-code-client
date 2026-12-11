#!/usr/bin/env bash
# Runs inside the Linux container: three self-tests under a virtual display, results in /out.
#  1. real:     the real `claude` CLI (not signed in), proving spawn + stream-json + the error path on Linux.
#  2. replay:   a stream recorded from the real CLI, replayed by test/fake-claude.mjs, proving the streamed reply renders.
#  3. appimage: the packaged AppImage running the replay, proving the package starts.
set -u
OUT=${OUT:-/out}
mkdir -p "$OUT"
export COWORKER_CLAUDE_CONFIG_DIR=/tmp/empty-claude-profile   # an empty profile: no sign-in can be found
mkdir -p "$COWORKER_CLAUDE_CONFIG_DIR"
unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN
status=0

echo "== 1. real CLI ($(claude --version))"
xvfb-run -a -s "-screen 0 1280x860x24" ./node_modules/.bin/electron . --no-sandbox --selftest="$OUT/real" || status=1
echo "== 2. replay of a recorded real stream"
COWORKER_CLAUDE_BIN=/app/test/fake-claude.mjs xvfb-run -a -s "-screen 0 1280x860x24" ./node_modules/.bin/electron . --no-sandbox --selftest="$OUT/replay" || status=1
echo "== 3. packaged AppImage"
APPIMAGE=$(ls release/*.AppImage | head -1)
COWORKER_CLAUDE_BIN=/app/test/fake-claude.mjs xvfb-run -a -s "-screen 0 1280x860x24" "$APPIMAGE" --appimage-extract-and-run --no-sandbox --selftest="$OUT/appimage" || status=1
echo "== 4. installed .deb"
DEB=$(ls release/*.deb | head -1) && dpkg-deb -I "$DEB" | sed -n "1,12p" && (apt-get install -y -qq "./$DEB" >/dev/null 2>&1 || dpkg -i "$DEB") && COWORKER_CLAUDE_BIN=/app/test/fake-claude.mjs xvfb-run -a -s "-screen 0 1280x860x24" coworker-code --no-sandbox --selftest="$OUT/deb" || status=1
ls -la release > "$OUT/release-files.txt"
exit $status
