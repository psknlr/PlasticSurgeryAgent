# PlastiCraft signed-in workspace on Cloudflare

> `plasti.impf.ai` serves the public, device-local [capture page](../../design/browser_capture_zh.md) from GitHub Pages
> (the `gh-pages` branch). The signed-in workspace needs a hostname of its own, called `<workspace host>` below. Nothing
> in this directory names one: `deploy.sh` takes it from `SITE_URL`, and the workflow deploys nothing until the
> repository variable `SITE_URL` is set. Leave the capture site's DNS record alone.

One Worker serves the site. People sign in with their **impf.ai account**: the accounts of the TaoChronos console
(console.impf.ai), the same ones that sign in at chat.impf.ai. The API runs in a container that starts when it is
needed.

```
browser ──HTTPS──▶ Worker "plasticraft" (src/index.js, src/gate.js)
                    ├─ /auth/…, /account/…  ──service binding CONSOLE──▶ TaoChronos console (taochronos-console)
                    ├─ /signin              the sign-in page (static/signin.html)
                    ├─ /static/…            the workspace's files, served by Cloudflare directly (_headers)
                    └─ everything else      signed-in people only: the session is checked with the console
                                            (GET /auth/me, remembered for a minute), then
                                            /  → the workspace page
                                            /v1/…, /docs → Durable Object "main" ──▶ container (../../Dockerfile)
                                                           with X-PC-Account: usr_… and the gateway's token
```

## How sign-in works

- **The console's own flows.** The Worker passes `/auth/…` and `/account/…` to the console exactly as TaoChronos's
  own site does (its `cloud/site/src/account.js`). It sends the browser's origin, fetch metadata, user agent, address
  and the two account cookies, and nothing else. It returns the console's answer with those cookies. The cookies are
  `__Host-` cookies, so a session made at the workspace's hostname belongs to that hostname only. The sign-in page
  (`plasticraft/api/static/js/signin.js`) uses the same steps as TaoChronos's page:
  - a password;
  - an emailed code;
  - a passkey (relying party `impf.ai`);
  - a recovery code, when a passkey protects the account;
  - a forgotten password: an emailed code, then a new password;
  - registration, when the console has it open;
  - Turnstile, when the console uses it.
- **The gate.** Every other path needs a session. The Worker asks the console who the `__Host-tcs` cookie belongs to.
  When nobody is signed in:
  - pages go to `/signin?next=…`, and the sign-in page brings the reader back, `#/…` fragment included;
  - API calls get `401 {"error": "sign_in"}`, and the workspace sends the reader to the sign-in page when it sees one.
- **Errors.** A console that cannot be reached gives a 503, so nobody is shown as signed out. A change sent from
  another site (`Sec-Fetch-Site`, `Origin`) is refused with a 403.
- **The container trusts the Worker only.** The Durable Object starts the container with a random token that it keeps
  in its storage (`PLASTICRAFT_GATEWAY_TOKEN`), and adds the token to every call it forwards. The server answers
  nothing without the token (`GatewayOnly` in `plasticraft/api/app.py`). It also needs `X-PC-Account` for every call
  that acts for someone. The Worker removes any `X-PC-*` header and every cookie the browser sent before it adds its
  own.
- **Who you are inside.** This depends on `PLASTICRAFT_DEMO` in `wrangler.toml`:
  - `"1"`, the default here: a signed-in person picks one of the synthetic demo identities, as in development. The
    top bar shows the impf.ai address and a **Sign out** button.
  - `"0"`: the account alone decides who someone is. The secret `PLASTICRAFT_ACCOUNTS` maps accounts to users of the
    institution's directory, `{"usr_…": "<user id>"}`; the synthetic `U-SURG-01` exists only in demo mode. An account
    that is not mapped, or is mapped to a user the directory lacks, is refused with `403 no_role`, and demo tokens mean
    nothing. The default non-demo service starts with no synthetic identities or cases. An institutional directory
    and data adapter must be supplied separately. Account mapping alone does not provision users. Keep the database
    independent of the demo.
- **Headers.** Every answer carries HSTS, `nosniff` and `X-Frame-Options: DENY`. Pages get a content-security policy
  that allows only this origin and Turnstile. API answers get `default-src 'none'; sandbox`. FastAPI's `/docs` page
  is allowed jsDelivr, which it loads Swagger UI from.

## What it needs (once)

1. **A hostname of its own.** Choose an unused name in a zone of the console's Cloudflare account, for example a
   subdomain of impf.ai, and set it as the repository variable `SITE_URL` (`https://<workspace host>`, under Settings
   → Secrets and variables → Actions → Variables). Do not use plasti.impf.ai: it belongs to the capture page.
2. **TaoChronos's console must accept this origin.** Add `https://<workspace host>` to `CONSOLE_ORIGIN` in TaoChronos's
   `cloud/console/wrangler.toml`. That repository's `cloud/console/test/run.sh` replaces that exact line, so update
   it too. Then deploy the console with its Platform workflow. Until then the console refuses every sign-in step from
   this site with `403 origin`, and the sign-in page says "The account service doesn't accept sign-ins from this
   address yet". `deploy.sh` checks this and warns.
3. **Turnstile must list this hostname.** In the Cloudflare dashboard, go to **Turnstile → the console's widget →
   Settings → Hostname management → Add hostname**, add `<workspace host>`, and save. The console refuses a token solved
   on a host the widget does not list (TaoChronos's `docs/platform.md` §6.1).
4. **This repository's secrets.** `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, under Settings → Secrets and
   variables → Actions:
   - The account must be the one the console runs in, because a service binding reaches only Workers of its own
     account.
   - The token needs Account → Workers Scripts → Edit, Account → Containers → Edit, and Zone (impf.ai) → Workers
     Routes → Edit. TaoChronos's own deploy token already has these.
   - Containers need the Workers Paid plan.
5. **DNS.** `<workspace host>` must have no DNS record of its own. Cloudflare creates the record and the certificate
   for the Worker's custom domain on the first deploy. If the deploy reports an existing record, choose another name
   rather than deleting a record another site may use.

## Deploying

`.github/workflows/deploy.yml` deploys from `main` once the tests in `ci.yml` pass. You can also start it with
**Actions → deploy → Run workflow**. It runs `deploy.sh`, which:

1. stops unless `SITE_URL` is `https://<host>`, then copies `plasticraft/api/static` into `_site/static`;
2. binds the console, and stops if the console is not in the account, then adds `<host>` as the custom domain;
3. checks that the account can run containers;
4. runs `wrangler deploy`, which builds and pushes the container image from `../../Dockerfile` with Docker;
5. checks the site over HTTPS:
   - the sign-in page and its headers, and the workspace's files;
   - `/auth/me` reaches the console;
   - `/v1/whoami` answers `401 sign_in`;
   - `/` redirects to `/signin`.

By hand, with Docker and the three variables set:

```bash
SITE_URL=https://… CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… bash deploy/cloudflare/deploy.sh
```

## On your own machine

```bash
bash deploy/cloudflare/dev.sh
```

This serves the real Worker and container at http://localhost:8787 (it needs Docker). The TaoChronos console is
replaced by a stand-in, `dev/console.js`: use any address with the password `correct horse battery staple`, or the
emailed code `123456`. Without Cloudflare at all, `plasticraft serve` runs the API and workspace with the demo
identities. Its `/signin` page says there is no account service and opens the workspace.

## Tests

- `node --test deploy/cloudflare/test/*.test.mjs` tests the gate. It covers:
  - what reaches the console and what comes back;
  - the session cache and sign-out;
  - signed-out pages and API calls;
  - forged `X-PC-*` headers;
  - cross-site changes;
  - each answer's headers.
- `demo/test_signin.py` tests the API behind the gate: the gateway token, the account, and demo versus account
  identities.
- `ci.yml` builds the image, starts it as the Worker does, and checks that it answers only through the gateway.

## Running it

- **One container for everyone** (`max_instances = 1`, one Durable Object named "main"). Everyone who signs in shares
  the demo's runs, reviews and escalations, and they live in memory. After `SLEEP_AFTER` (20 minutes) without calls
  the container sleeps, and the next call starts it from the seeded demo again. That takes a few seconds, during
  which the API answers `503 starting` with `Retry-After`.
- **Size.** `basic` (1/4 vCPU, 1 GiB). The server starts in about 3 s on a full core and uses about 50 MB.
- **No internet.** The container has `enableInternet = false`. The demo needs nothing outside, and the optional
  Claude provider is off.
- **Logs.** Workers observability is on. The container's own log is in the Cloudflare dashboard, under Workers →
  plasticraft → Containers.
