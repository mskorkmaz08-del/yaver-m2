#!/bin/bash
# Puts all of Yaver Mark II inside the Mac app: the app's own files plus the
# libraries and models it would otherwise fetch from the internet (Three.js,
# MediaPipe and its hand and pose models, the Anthropic SDK). Their web
# addresses are rewritten to the app's own local server, http://127.0.0.1:8788.
#
#   mac/bundle-web.sh <output folder>
#
# Needs node/npm and curl. What still uses the internet: the AI services
# (Gemini, the Anthropic API), and the optional in-browser voice (Kokoro) and
# local model (WebLLM), which download big models on first use anyway.
set -euo pipefail
OUT="${1:?output folder}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCAL="http://127.0.0.1:8788"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

rm -rf "$OUT"; mkdir -p "$OUT"
cp -R "$ROOT"/index.html "$ROOT"/style.css "$ROOT"/academy.css "$ROOT"/tutor.css "$ROOT"/manifest.webmanifest "$ROOT"/sw.js \
  "$ROOT"/icons "$ROOT"/src "$ROOT"/gym "$ROOT"/mini-yaver "$OUT"/

# Rewrite the internet addresses of what's bundled (not in vendor/ itself).
find "$OUT" -type f \( -name '*.js' -o -name '*.html' -o -name '*.mjs' \) -print0 | xargs -0 sed -i.bak \
  -e "s#https://cdn.jsdelivr.net/npm/three@#$LOCAL/vendor/npm/three@#g" \
  -e "s#https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@#$LOCAL/vendor/npm/@mediapipe/tasks-vision@#g" \
  -e "s#https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@#$LOCAL/vendor/npm/@anthropic-ai/sdk@#g" \
  -e "s#https://storage.googleapis.com/mediapipe-models/#$LOCAL/vendor/mediapipe-models/#g"
find "$OUT" -name '*.bak' -delete

V="$OUT/vendor/npm"
mkdir -p "$V"
(cd "$TMP" && npm init -y >/dev/null && npm install --silent --no-audit --no-fund three@0.160.0 @mediapipe/tasks-vision@0.10.14 @anthropic-ai/sdk@1.17.0 esbuild@0.24.0 >/dev/null)
N="$TMP/node_modules"

mkdir -p "$V/three@0.160.0/examples"
cp -R "$N/three/build" "$V/three@0.160.0/build"
cp -R "$N/three/examples/jsm" "$V/three@0.160.0/examples/jsm"

M="$V/@mediapipe/tasks-vision@0.10.14"
mkdir -p "$M"
cp "$N/@mediapipe/tasks-vision/vision_bundle.mjs" "$N/@mediapipe/tasks-vision/vision_bundle.cjs" "$M/"
cp -R "$N/@mediapipe/tasks-vision/wasm" "$M/wasm"

# jsDelivr's "+esm" is a browser ES module build: make the same with esbuild.
A="$V/@anthropic-ai/sdk@1.17.0"
mkdir -p "$A"
echo 'export { default } from "@anthropic-ai/sdk";' > "$TMP/sdk-entry.mjs"
(cd "$TMP" && npx esbuild sdk-entry.mjs --bundle --format=esm --platform=browser --log-level=warning --outfile="$A/+esm")

# The hand and pose models.
for p in \
  hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task \
  pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task \
  pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task \
  pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task; do
  mkdir -p "$OUT/vendor/mediapipe-models/$(dirname "$p")"
  curl -fsSL --retry 3 -o "$OUT/vendor/mediapipe-models/$p" "https://storage.googleapis.com/mediapipe-models/$p"
done

# Nothing bundled may still point at the internet.
if grep -rnE "https://(cdn.jsdelivr.net/npm/(three|@mediapipe|@anthropic-ai)|storage.googleapis.com/mediapipe-models)" "$OUT" --include=*.js --include=*.html | grep -v "^$OUT/vendor/"; then
  echo "Some addresses weren't rewritten (above)."; exit 1
fi
du -sh "$OUT"
