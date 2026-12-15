#!/usr/bin/env bash
# PlastiCraft's Worker on this machine, at http://localhost:8787: the real Worker (src/), its container built from the
# repository's Dockerfile, the capture page and the workspace's files, and a stand-in for the TaoChronos console
# (dev/console.js: any address, password "correct horse battery staple" or emailed code 123456). Stop with Ctrl-C.
#
# Building the capture page downloads its runtime and model (tools/build_browser.py), or takes them from
# CAPTURE_ASSETS (an earlier build's static/facefit). The container needs Docker; without it, pass
# --enable-containers=false: the pages and the sign-in work, and the API answers 503.
set -euo pipefail
cd "$(dirname "$0")"
npm ci --ignore-scripts --no-audit --no-fund
rm -rf _site
python3 ../../tools/build_browser.py --workspace --out _site ${CAPTURE_ASSETS:+--assets "$CAPTURE_ASSETS"}
cp _headers _site/_headers
# the deployed config (it names no hostname: deploy.sh adds SITE_URL's), bound to the stand-in console
cp wrangler.toml wrangler.dev.toml
printf '\n[[services]]\nbinding = "CONSOLE"\nservice = "plasticraft-console-dev"\n' >> wrangler.dev.toml
WRANGLER_SEND_METRICS=false exec npx --no -- wrangler dev -c wrangler.dev.toml -c dev/wrangler.toml --port 8787 "$@"
