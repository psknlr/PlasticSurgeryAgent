#!/usr/bin/env bash
# Deploys PlastiCraft's signed-in workspace (the Worker "plasticraft") with its container, bound to the TaoChronos
# console for sign-in, then checks the site over HTTPS. Run by .github/workflows/deploy.yml, or by hand from anywhere.
#
# Environment: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (the account TaoChronos's console runs in); SITE_URL
# (required, https://<host>: the workspace's own hostname. Not plasti.impf.ai, which serves the public capture page from
# GitHub Pages); CONSOLE_SERVICE (default taochronos-console); PLASTICRAFT_ACCOUNTS (optional: with
# PLASTICRAFT_DEMO = "0" in wrangler.toml, which impf.ai account is which PlastiCraft user — set as a Worker secret).
# wrangler is the one package-lock.json names, installed here with no install script run; building the container's
# image needs Docker.
set -euo pipefail
cd "$(dirname "$0")"
SITE_URL="${SITE_URL:-}"
if ! [[ "$SITE_URL" =~ ^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
  echo "::error::set SITE_URL to the workspace's address, https://<host> with no path (deploy/cloudflare/README.md)"
  exit 1
fi
npm ci --ignore-scripts --no-audit --no-fund
CONSOLE_SERVICE="${CONSOLE_SERVICE:-taochronos-console}"
api="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID"
auth="Authorization: Bearer $CLOUDFLARE_API_TOKEN"
UA="plasticraft-deploy/1"
host="${SITE_URL#https://}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# ---------------------------------------------------------------- the files Cloudflare serves without the Worker
rm -rf _site
mkdir -p _site
cp -R ../../plasticraft/api/static _site/static
find _site -name '__pycache__' -prune -exec rm -rf {} +
cp _headers _site/_headers
echo "static files: $(find _site/static -type f | wc -l) ($(du -sh _site/static | cut -f1))"

# ---------------------------------------------------------------- the sign-in: TaoChronos's console, in this account
cp wrangler.toml wrangler.deploy.toml
if ! curl -A "$UA" -fsS -o /dev/null -H "$auth" "$api/workers/scripts/$CONSOLE_SERVICE/settings"; then
  echo "::error::the TaoChronos console's Worker ($CONSOLE_SERVICE) is not in this Cloudflare account: PlastiCraft signs people in through it. Deploy with the account the console runs in (deploy/cloudflare/README.md)."
  exit 1
fi
printf '\n[[services]]\nbinding = "CONSOLE"\nservice = "%s"\n' "$CONSOLE_SERVICE" >> wrangler.deploy.toml
echo "sign-in: through $CONSOLE_SERVICE"
# the hostname: Cloudflare points it at this Worker and issues its certificate. It puts a custom domain only on a name
# with no DNS record of the zone's own.
printf '\n[[routes]]\npattern = "%s"\ncustom_domain = true\n' "$host" >> wrangler.deploy.toml
echo "hostname: $host"

# ---------------------------------------------------------------- containers: the Workers Paid plan, and a token that may edit them
if ! curl -A "$UA" -fsS -o /dev/null -H "$auth" "$api/containers/me"; then
  echo "::error::this account cannot deploy containers: they need the Workers Paid plan, and the API token needs Account → Containers → Edit (deploy/cloudflare/README.md)."
  exit 1
fi

# ---------------------------------------------------------------- deploy
set +e
npx --no -- wrangler deploy --config wrangler.deploy.toml 2>&1 | tee "$work/deploy.log"
status=${PIPESTATUS[0]}
set -e
if [ "$status" != 0 ]; then
  if grep -q "externally managed DNS records" "$work/deploy.log"; then
    echo "::error::$host already has a DNS record, and Cloudflare puts a Worker's custom domain only on a name without one. That record may serve another site (plasti.impf.ai points at the public capture page on GitHub Pages): choose an unused hostname for SITE_URL rather than deleting it. The Worker is uploaded; only the name is missing."
  fi
  exit "$status"
fi
if [ -n "${PLASTICRAFT_ACCOUNTS:-}" ]; then
  printf '%s' "$PLASTICRAFT_ACCOUNTS" | npx --no -- wrangler secret put PLASTICRAFT_ACCOUNTS --config wrangler.deploy.toml >/dev/null
  echo "accounts: PLASTICRAFT_ACCOUNTS set"
fi

# ---------------------------------------------------------------- check the site over HTTPS
# the first time, the DNS record and the certificate take a few minutes
for i in $(seq 1 40); do
  if curl -A "$UA" -fsS --max-time 30 -D "$work/headers.txt" -o "$work/page.html" "$SITE_URL/signin" 2>/dev/null \
     && grep -qi '^server: cloudflare' "$work/headers.txt"; then
    break
  fi
  echo "waiting for $SITE_URL on Cloudflare ($i)"; sleep 15
done
if ! grep -qi '^server: cloudflare' "$work/headers.txt" 2>/dev/null; then
  echo "::error::$SITE_URL is not served by Cloudflare after 10 minutes: see the DNS record of $host"; exit 1
fi
grep -qi '^strict-transport-security' "$work/headers.txt"
grep -qi '^content-security-policy' "$work/headers.txt"
grep -q '/static/js/signin.js' "$work/page.html"
curl -A "$UA" -fsS --max-time 30 -o /dev/null "$SITE_URL/static/js/app.js"
curl -A "$UA" -fsS --max-time 30 -o /dev/null "$SITE_URL/static/models/lee-perry-smith/LeePerrySmith.glb"
echo "$SITE_URL: HTTPS from Cloudflare, the sign-in page and the workspace's files served"

# the console answers through the site
for i in $(seq 1 12); do
  code=$(curl -A "$UA" -s -o "$work/me.json" -w '%{http_code}' --max-time 30 "$SITE_URL/auth/me" || true)
  if [ "$code" = "401" ] && grep -q '"session"' "$work/me.json"; then break; fi
  echo "sign-in through the console answers $code ($i)"; sleep 10
done
if ! grep -q '"session"' "$work/me.json" 2>/dev/null; then
  echo "::error::$SITE_URL/auth/me does not reach the console's sign-in ($CONSOLE_SERVICE)"; exit 1
fi
# nothing of the workspace answers anyone signed out
code=$(curl -A "$UA" -s -o "$work/gate.json" -w '%{http_code}' --max-time 30 "$SITE_URL/v1/whoami" || true)
if [ "$code" != "401" ] || ! grep -q '"sign_in"' "$work/gate.json"; then
  echo "::error::$SITE_URL/v1/whoami answers $code to a request with no session: the API is not behind sign-in"; exit 1
fi
code=$(curl -A "$UA" -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 30 -H "Sec-Fetch-Mode: navigate" "$SITE_URL/" || true)
case "$code" in
  "302 $SITE_URL/signin") ;;
  *) echo "::error::$SITE_URL/ answers '$code' to a browser with no session, not a redirect to /signin"; exit 1 ;;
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
