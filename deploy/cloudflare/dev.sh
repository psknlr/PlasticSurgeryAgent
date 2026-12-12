#!/usr/bin/env bash
# PlastiCraft's Worker on this machine, at http://localhost:8787: the real Worker (src/), its container built from the
# repository's Dockerfile, the workspace's files, and a stand-in for the TaoChronos console (dev/console.js: any
# address, password "correct horse battery staple" or emailed code 123456). Needs Docker. Stop with Ctrl-C.
set -euo pipefail
cd "$(dirname "$0")"
npm ci --ignore-scripts --no-audit --no-fund
rm -rf _site
mkdir -p _site
cp -R ../../plasticraft/api/static _site/static
find _site -name '__pycache__' -prune -exec rm -rf {} +
cp _headers _site/_headers
# the deployed config without its custom domain, bound to the stand-in console
sed '/^\[\[routes\]\]/,/^custom_domain/d' wrangler.toml > wrangler.dev.toml
printf '\n[[services]]\nbinding = "CONSOLE"\nservice = "plasticraft-console-dev"\n' >> wrangler.dev.toml
WRANGLER_SEND_METRICS=false exec npx --no -- wrangler dev -c wrangler.dev.toml -c dev/wrangler.toml --port 8787 "$@"
