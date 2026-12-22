# Tests

Browser tests (Playwright, Chromium). Each file's header says what it checks and what it needs.

Run them all from anywhere:

    tests/run-all.sh

It serves the repo on `PORT` (default 8765) if nothing answers there, runs every `tests/*.mjs`, and prints PASS / SKIP / FAIL per file; it exits non-zero if any failed. `tutor-mac.mjs` is skipped unless `BRIDGE=/path/to/yaver/bridge/yaver-bridge.mjs` is set, and a test that exits with 2 counts as skipped (it needs setup). In the cloud container it picks up `CHROMIUM=/opt/pw-browsers/chromium`, `THREE_DIR` and `DEPS` (local copies of the jsDelivr packages under `/tmp/deps/node_modules`) by itself.

One test on its own:

    python3 -m http.server 8765 &
    node tests/ui-smoke.mjs            # PORT=8775 or BASE=http://host:port for another server

`ui-smoke.mjs` checks the home screen at 1440x900, 900x700 and 390x844 (no errors, no sideways scroll, the orb, modules, clock and ask box visible and uncovered), every module and its Back button, the Academy deep links, the Tutor's model buttons, button names, Tab order and focus, that nothing opens the microphone on load, the frame rate, and the bundled fonts. Checks that depend on work still landing (no microphone on load, bundled fonts) are warnings until the code has them (`yaver-wake-on` in `src/`, `src/ui/hud.css` using `src/ui/fonts`), then failures.
