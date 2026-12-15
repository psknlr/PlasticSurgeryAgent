# PlastiCraft on Cloudflare: one site, plasti.impf.ai

One Worker serves the whole site. The public, device-local [capture page](../../design/browser_capture_zh.md) is at
`/`, for anyone, with no sign-in. The signed-in workspace is at `/workspace`. People sign in with their **impf.ai
account**: the accounts of the TaoChronos console (console.impf.ai), the same ones that sign in at chat.impf.ai. The
API runs in a container that starts when it is needed.

```
browser ──HTTPS──▶ Worker "plasticraft" (src/index.js, src/gate.js)
                    ├─ /, /index.html       the capture page (its entry, from the files), for anyone
                    ├─ /static/…            the files of both, served by Cloudflare directly (_headers):
                    │                       the capture page's in static/facefit/, the workspace's beside them
                    ├─ /auth/…, /account/…  ──service binding CONSOLE──▶ TaoChronos console (taochronos-console)
                    ├─ /signin              the sign-in page (static/signin.html)
                    └─ everything else      signed-in people only: the session is checked with the console
                                            (GET /auth/me, remembered for a minute), then
                                            /workspace → the workspace page
                                            /v1/…, /docs → Durable Object "main" ──▶ container (../../Dockerfile)
                                                           with X-PC-Account: usr_… and the gateway's token
```

The site's address is `SITE_URL`, by default `https://plasti.impf.ai`. Before the first deploy, GitHub Pages serves
the capture page alone there, from the `gh-pages` branch. The first deploy moves the name to this Worker, which
serves the same page (see [DNS](#what-it-needs-once)).

## How sign-in works

- **The console's own flows.** The Worker passes `/auth/…` and `/account/…` to the console exactly as TaoChronos's
  own site does (its `cloud/site/src/account.js`). It sends the browser's origin, fetch metadata, user agent, address
  and the two account cookies, and nothing else. It returns the console's answer with those cookies. The cookies are
  `__Host-` cookies, so a session made at the site's hostname belongs to that hostname only. The sign-in page
  (`plasticraft/api/static/js/signin.js`) uses the same steps as TaoChronos's page:
  - a password;
  - an emailed code;
  - a passkey (relying party `impf.ai`);
  - a recovery code, when a passkey protects the account;
  - a forgotten password: an emailed code, then a new password;
  - registration, when the console has it open;
  - Turnstile, when the console uses it.
- **The gate.** Apart from the capture page, the sign-in page and the static files, every path needs a session. The
  Worker asks the console who the `__Host-tcs` cookie belongs to. When nobody is signed in:
  - pages go to `/signin?next=…` (`/workspace` to plain `/signin`), and the sign-in page brings the reader back,
    `#/…` fragment included, by default to `/workspace` (`plasticraft/api/static/js/next.js`);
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
- **Headers.** Every answer carries HSTS, `nosniff` and `X-Frame-Options: DENY`. The capture page gets its own
  content-security policy, the one its HTML carries (this origin's files only, WebAssembly for the face model, no
  requests elsewhere), and may use the camera. The workspace's pages get a policy that allows only this origin and
  Turnstile; the workspace page may use the camera for its own photograph capture, the sign-in page may not. API
  answers get `default-src 'none'; sandbox`. FastAPI's `/docs` page is allowed jsDelivr, which it loads Swagger UI
  from. `_headers` gives the files Cloudflare serves the same policies, and the printable guide none, since a page
  policy could stop a browser's PDF viewer. `test/gate.test.mjs` holds the two to each other.

## What it needs (once)

1. **This repository's secrets.** `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, under Settings → Secrets and
   variables → Actions:
   - The account must be the one the console runs in, because a service binding reaches only Workers of its own
     account.
   - The token needs Account → Workers Scripts → Edit, Account → Containers → Edit, and Zone (impf.ai) → Workers
     Routes → Edit. TaoChronos's own deploy token already has these.
   - Containers need the Workers Paid plan.
2. **TaoChronos's console must accept this origin.** Add `https://plasti.impf.ai` to `CONSOLE_ORIGIN` in TaoChronos's
   `cloud/console/wrangler.toml`. That repository's `cloud/console/test/run.sh` replaces that exact line, so update
   it too. Then deploy the console with its Platform workflow. Until then the console refuses every sign-in step from
   this site with `403 origin`, and the sign-in page says "The account service doesn't accept sign-ins from this
   address yet". The capture page works without it. `deploy.sh` checks this and warns.
3. **Turnstile must list this hostname.** In the Cloudflare dashboard, go to **Turnstile → the console's widget →
   Settings → Hostname management → Add hostname**, add `plasti.impf.ai`, and save. The console refuses a token solved
   on a host the widget does not list (TaoChronos's `docs/platform.md` §6.1).
4. **DNS.** Nothing to do by hand. A Worker's custom domain needs a name with no DNS record of its own, and
   `wrangler deploy`, run without a terminal as here, replaces any record the name has. So `deploy.sh` looks first
   and goes on only when the name is already this Worker's, has no record, or is plasti.impf.ai's GitHub Pages record
   (a CNAME to `psknlr.github.io`). That record it replaces: the capture page moves from GitHub Pages to the Worker
   in one step, and the deploy then checks the site over HTTPS. Any other record stops the deploy before anything
   changes. If Cloudflare declines to replace the Pages record, the deploy says so: delete that CNAME in the zone's
   DNS and run it again (the capture page is offline in between).
5. **After the move.** Keep the `gh-pages` branch: the build reads the guide and the public-scan sample from it.
   GitHub Pages no longer serves plasti.impf.ai. Turn it off under Settings → Pages, or leave it, and its github.io
   address keeps forwarding to plasti.impf.ai.

To deploy elsewhere, set the repository variable `SITE_URL` (`https://<host>`) to an unused name in a zone of the
console's account, and use that origin and host in steps 2 and 3.

## Deploying

`.github/workflows/deploy.yml` deploys from `main` once the tests in `ci.yml` pass. You can also start it with
**Actions → deploy → Run workflow**. It runs `deploy.sh`, which:

1. stops unless `SITE_URL` (by default `https://plasti.impf.ai`) is `https://<host>`;
2. binds the console, and stops if the console is not in the account;
3. checks the hostname (step 4 above), then adds it as the custom domain;
4. checks that the account can run containers;
5. builds `_site` with `tools/build_browser.py --workspace`: the capture page, downloaded and checked against
   `web/facefit/assets.lock.json`, and the workspace's files from `plasticraft/api/static`;
6. runs `wrangler deploy`, which uploads the files and builds and pushes the container image from `../../Dockerfile`
   with Docker;
7. checks the site over HTTPS:
   - the sign-in page and its headers, and the workspace's files;
   - the capture page at `/`, its policy and camera permission, the face model and its WebAssembly;
   - `/auth/me` reaches the console;
   - `/v1/whoami` answers `401 sign_in`;
   - `/workspace` redirects to `/signin`.

By hand, with Docker, Python 3 and the two secrets set:

```bash
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… bash deploy/cloudflare/deploy.sh
```

`CAPTURE_ASSETS=<an earlier build's static/facefit>` builds the capture page without downloading.

## On your own machine

```bash
bash deploy/cloudflare/dev.sh
```

This serves the real Worker, the capture page and the container at http://localhost:8787 (the container needs
Docker; without it, add `--enable-containers=false`, and the API answers 503). The TaoChronos console is replaced by a
stand-in, `dev/console.js`: use any address with the password `correct horse battery staple`, or the emailed code
`123456`. Without Cloudflare at all, `plasticraft serve` runs the API and workspace with the demo identities, at `/`
and `/workspace`. Its `/signin` page says there is no account service and opens the workspace.

## Tests

- `node --test deploy/cloudflare/test/*.test.mjs` tests the gate. It covers:
  - the capture page for anyone, with no question to the console;
  - what reaches the console and what comes back;
  - the session cache and sign-out;
  - signed-out pages and API calls;
  - forged `X-PC-*` headers;
  - cross-site changes;
  - each answer's headers, and `_headers` against the Worker's own policies and the capture page's HTML.
- `demo/js/signin.test.mjs` tests where the sign-in page sends a person: the workspace by default, this site only.
- `demo/test_tools.py` (`BrowserBuildTests`) tests the build of `_site`: the workspace beside the capture page, and a
  file both use that differs stops the build.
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
