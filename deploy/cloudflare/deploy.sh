#!/usr/bin/env bash
# Deploys PlastiCraft at one hostname (the Worker "plasticraft"): the public capture page, and the signed-in workspace
# with its container, bound to the TaoChronos console for sign-in. Then checks the site over HTTPS. Run by
# .github/workflows/deploy.yml, or by hand from anywhere.
#
# Environment: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (the account TaoChronos's console runs in); SITE_URL
# (default https://plasti.impf.ai); CONSOLE_SERVICE (default taochronos-console); PLASTICRAFT_ACCOUNTS (optional: with
# PLASTICRAFT_DEMO = "0" in wrangler.toml, which impf.ai account is which PlastiCraft user — set as a Worker secret);
# CAPTURE_ASSETS (optional: an offline copy of the capture page's downloaded files, for tools/build_browser.py
# --assets). Building the capture page needs Python 3 and downloads its runtime and model unless CAPTURE_ASSETS is
# set. wrangler is the one package-lock.json names, installed here with no install script run; building the
# container's image needs Docker.
set -euo pipefail
cd "$(dirname "$0")"
SITE_URL="${SITE_URL:-https://plasti.impf.ai}"
if ! [[ "$SITE_URL" =~ ^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
  echo "::error::set SITE_URL to the site's address, https://<host> with no path (deploy/cloudflare/README.md)"
  exit 1
fi
host="${SITE_URL#https://}"
# The one DNS record this deploy may replace: plasti.impf.ai's CNAME to GitHub Pages, where the capture page was
# served from the gh-pages branch before this Worker served it together with the workspace.
PAGES_HOST="plasti.impf.ai"
PAGES_TARGET="psknlr.github.io"
CONSOLE_SERVICE="${CONSOLE_SERVICE:-taochronos-console}"
api="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID"
auth="Authorization: Bearer $CLOUDFLARE_API_TOKEN"
UA="plasticraft-deploy/1"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# ---------------------------------------------------------------- the sign-in: TaoChronos's console, in this account
cp wrangler.toml wrangler.deploy.toml
if ! curl -A "$UA" -fsS -o /dev/null -H "$auth" "$api/workers/scripts/$CONSOLE_SERVICE/settings"; then
  echo "::error::the TaoChronos console's Worker ($CONSOLE_SERVICE) is not in this Cloudflare account: PlastiCraft signs people in through it. Deploy with the account the console runs in (deploy/cloudflare/README.md)."
  exit 1
fi
printf '\n[[services]]\nbinding = "CONSOLE"\nservice = "%s"\n' "$CONSOLE_SERVICE" >> wrangler.deploy.toml
echo "sign-in: through $CONSOLE_SERVICE"

# ---------------------------------------------------------------- the hostname
# Cloudflare points it at this Worker and issues its certificate. wrangler deploy, run without a terminal, replaces
# whatever DNS record the name already has, so the name is checked here first: it must be this Worker's already,
# have no record, or be the GitHub Pages record above.
if ! curl -A "$UA" -fsS -o "$work/domains.json" -H "$auth" "$api/workers/domains?hostname=$host"; then
  echo "::error::cannot list this account's Worker custom domains: the token needs Account → Workers Scripts (deploy/cloudflare/README.md)"
  exit 1
fi
owner=$(python3 - "$host" "$work/domains.json" <<'PY'
import json, sys
host, path = sys.argv[1:]
with open(path, encoding="utf-8") as f:
    domains = json.load(f).get("result") or []
print(" ".join(sorted({str(d.get("service")) for d in domains if str(d.get("hostname", "")).lower() == host})))
PY
)
replaces_pages=0
case "$owner" in
  plasticraft) echo "hostname: $host, already this Worker's" ;;
  "")
    # not a custom domain yet: what the name has now, as anyone looks it up
    for type in A AAAA; do
      if ! curl -A "$UA" -fsS --max-time 30 -H "accept: application/dns-json" -o "$work/dns-$type.json" \
           "https://cloudflare-dns.com/dns-query?name=$host&type=$type"; then
        echo "::error::cannot look up $host in DNS"; exit 1
      fi
    done
    state=$(python3 - "$host" "$work/dns-A.json" "$work/dns-AAAA.json" <<'PY'
import json, sys
host, *paths = sys.argv[1:]
answers = []
for path in paths:
    with open(path, encoding="utf-8") as f:
        answers += json.load(f).get("Answer") or []
kinds = {1: "A", 5: "CNAME", 28: "AAAA"}
own = sorted({f"{kinds.get(a.get('type'), a.get('type'))} {str(a.get('data', '')).rstrip('.').lower()}"
              for a in answers if str(a.get("name", "")).rstrip(".").lower() == host})
print("; ".join(own[:4]) if own else "none")
PY
)
    if [ "$state" = "none" ]; then
      echo "hostname: $host, a new name"
    elif [ "$host" = "$PAGES_HOST" ] && [ "$state" = "CNAME $PAGES_TARGET" ]; then
      replaces_pages=1
      echo "hostname: $host, moving from GitHub Pages ($PAGES_TARGET) to this Worker, which serves the same capture page and the workspace"
    else
      echo "::error::$host already has DNS records ($state) that this Worker did not make, and the deploy would replace them. Choose an unused hostname for SITE_URL, or remove those records yourself if nothing needs them (deploy/cloudflare/README.md)."
      exit 1
    fi
    ;;
  *) echo "::error::$host is the custom domain of another Worker ($owner): choose another hostname for SITE_URL"; exit 1 ;;
esac
printf '\n[[routes]]\npattern = "%s"\ncustom_domain = true\n' "$host" >> wrangler.deploy.toml

# ---------------------------------------------------------------- containers: the Workers Paid plan, and a token that may edit them
if ! curl -A "$UA" -fsS -o /dev/null -H "$auth" "$api/containers/me"; then
  echo "::error::this account cannot deploy containers: they need the Workers Paid plan, and the API token needs Account → Containers → Edit (deploy/cloudflare/README.md)."
  exit 1
fi

# ---------------------------------------------------------------- the files Cloudflare serves without the Worker
# the capture page (its entry at /index.html, its files under static/facefit/) and the workspace's (static/)
npm ci --ignore-scripts --no-audit --no-fund
rm -rf _site
python3 ../../tools/build_browser.py --workspace --out _site ${CAPTURE_ASSETS:+--assets "$CAPTURE_ASSETS"}
cp _headers _site/_headers
echo "files: $(find _site -type f | wc -l) ($(du -sh _site | cut -f1)), the capture page's and the workspace's"

# ---------------------------------------------------------------- deploy
set +e
npx --no -- wrangler deploy --config wrangler.deploy.toml 2>&1 | tee "$work/deploy.log"
status=${PIPESTATUS[0]}
set -e
if [ "$status" != 0 ]; then
  if grep -q "externally managed DNS records" "$work/deploy.log"; then
    if [ "$replaces_pages" = 1 ]; then
      echo "::error::Cloudflare did not replace $host's GitHub Pages record. Delete that record (CNAME $host → $PAGES_TARGET) in the zone's DNS and run the deploy again: the capture page is offline from the deletion until the deploy ends. The Worker is uploaded; only the name is missing."
    else
      echo "::error::$host already has a DNS record, and Cloudflare puts a Worker's custom domain only on a name without one. The Worker is uploaded; only the name is missing."
    fi
  fi
  exit "$status"
fi
if [ -n "${PLASTICRAFT_ACCOUNTS:-}" ]; then
  printf '%s' "$PLASTICRAFT_ACCOUNTS" | npx --no -- wrangler secret put PLASTICRAFT_ACCOUNTS --config wrangler.deploy.toml >/dev/null
  echo "accounts: PLASTICRAFT_ACCOUNTS set"
fi

# ---------------------------------------------------------------- check the site over HTTPS
fail() { echo "::error::$*"; exit 1; }
# the first time, the DNS record and the certificate take a few minutes (and a resolver may still hold the old record)
for i in $(seq 1 40); do
  if curl -A "$UA" -fsS --max-time 30 -D "$work/headers.txt" -o "$work/page.html" "$SITE_URL/signin" 2>/dev/null \
     && grep -qi '^server: cloudflare' "$work/headers.txt"; then
    break
  fi
  echo "waiting for $SITE_URL on Cloudflare ($i)"; sleep 15
done
grep -qi '^server: cloudflare' "$work/headers.txt" 2>/dev/null || fail "$SITE_URL is not served by Cloudflare after 10 minutes: see the DNS record of $host"
grep -qi '^strict-transport-security' "$work/headers.txt" || fail "$SITE_URL/signin has no HSTS header"
grep -qi '^content-security-policy' "$work/headers.txt" || fail "$SITE_URL/signin has no content-security policy"
grep -q '/static/js/signin.js' "$work/page.html" || fail "$SITE_URL/signin is not the sign-in page"
curl -A "$UA" -fsS --max-time 30 -o /dev/null "$SITE_URL/static/js/app.js" || fail "the workspace's files are not served"
curl -A "$UA" -fsS --max-time 30 -o /dev/null "$SITE_URL/static/models/lee-perry-smith/LeePerrySmith.glb" || fail "the workspace's head model is not served"

# the capture page, for anyone: its policy lets it compile the face model and use the camera, and its files are there
curl -A "$UA" -fsS --max-time 30 -D "$work/capture.txt" -o "$work/capture.html" "$SITE_URL/" || fail "$SITE_URL/ does not answer"
grep -q 'static/facefit/main.js' "$work/capture.html" || fail "$SITE_URL/ is not the capture page"
grep -qi "^content-security-policy:.*'wasm-unsafe-eval'" "$work/capture.txt" || fail "$SITE_URL/ has not the capture page's policy"
grep -qi '^permissions-policy: camera=(self)' "$work/capture.txt" || fail "$SITE_URL/ may not use the camera"
for f in face_landmarker.task vision_bundle.mjs sample.html sample.glb guide.pdf; do
  curl -A "$UA" -fsS --max-time 60 -o /dev/null "$SITE_URL/static/facefit/$f" || fail "$SITE_URL/static/facefit/$f is not served"
done
type=$(curl -A "$UA" -fsS --max-time 60 -o /dev/null -w '%{content_type}' "$SITE_URL/static/facefit/wasm/vision_wasm_internal.wasm") \
  || fail "the face model's WebAssembly is not served"
[ "$type" = "application/wasm" ] || fail "the face model's WebAssembly is served as '$type', not application/wasm"
echo "$SITE_URL: HTTPS from Cloudflare; the capture page, the sign-in page and both sites' files served"

# the console answers through the site
for i in $(seq 1 12); do
  code=$(curl -A "$UA" -s -o "$work/me.json" -w '%{http_code}' --max-time 30 "$SITE_URL/auth/me" || true)
  if [ "$code" = "401" ] && grep -q '"session"' "$work/me.json"; then break; fi
  echo "sign-in through the console answers $code ($i)"; sleep 10
done
grep -q '"session"' "$work/me.json" 2>/dev/null || fail "$SITE_URL/auth/me does not reach the console's sign-in ($CONSOLE_SERVICE)"
# nothing of the workspace answers anyone signed out
code=$(curl -A "$UA" -s -o "$work/gate.json" -w '%{http_code}' --max-time 30 "$SITE_URL/v1/whoami" || true)
if [ "$code" != "401" ] || ! grep -q '"sign_in"' "$work/gate.json"; then
  fail "$SITE_URL/v1/whoami answers $code to a request with no session: the API is not behind sign-in"
fi
code=$(curl -A "$UA" -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 30 -H "Sec-Fetch-Mode: navigate" "$SITE_URL/workspace" || true)
case "$code" in
  "302 $SITE_URL/signin") ;;
  *) fail "$SITE_URL/workspace answers '$code' to a browser with no session, not a redirect to /signin" ;;
esac
echo "$SITE_URL: sign-in through $CONSOLE_SERVICE, the workspace for signed-in people only"

# does the console take sign-ins from this origin (its CONSOLE_ORIGIN)? A sign-out with no session changes nothing.
code=$(curl -A "$UA" -s -o "$work/origin.json" -w '%{http_code}' --max-time 30 -X POST -H "Content-Type: application/json" \
  -H "Origin: $SITE_URL" -H "Sec-Fetch-Site: same-origin" -d '{}' "$SITE_URL/auth/signout" || true)
if [ "$code" = "403" ] && grep -q '"origin"' "$work/origin.json"; then
  echo "::warning::the console does not take sign-ins from $SITE_URL yet: add it to CONSOLE_ORIGIN in TaoChronos's cloud/console/wrangler.toml and deploy the console; add $host to the console's Turnstile widget too (deploy/cloudflare/README.md)"
else
  echo "the console takes sign-ins from $SITE_URL (sign-out answered $code); its Turnstile widget must list $host too"
fi
if [ "$replaces_pages" = 1 ]; then
  echo "::notice::$host is served by this Worker now, not by GitHub Pages. Keep the gh-pages branch: the build reads the guide and the sample from it. GitHub Pages may be turned off (Settings → Pages); left on, its github.io address forwards here."
fi
