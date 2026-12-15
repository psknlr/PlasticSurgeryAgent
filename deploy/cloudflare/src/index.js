// PlastiCraft at one hostname (deploy.sh: SITE_URL, plasti.impf.ai): the public capture page and the signed-in
// workspace. The Worker (gate.js: the pages, sign-in through the TaoChronos console, the gate) and the Durable Object
// that starts the API's container (../../Dockerfile) on demand and forwards the signed-in calls to it. Deployed by
// deploy.sh (.github/workflows/deploy.yml); README.md says what it needs.
//
// One container serves everyone (one object, "main"): the demo's runs, reviews and escalations are shared by all who
// sign in, and live in its memory — after SLEEP_AFTER without calls it sleeps, and wakes to the seeded demo again.

import { Container } from "@cloudflare/containers";
import { json, route } from "./gate.js";

const PORT = 8080;
// a container starting from its image: the instance, then Python, the server and the seeded demo (seconds)
const START = { instanceGetTimeoutMS: 60_000, portReadyTimeoutMS: 120_000, waitInterval: 500 };

const randomToken = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** What the page is told while the container cannot be reached; `unsent`: the call never reached it. */
const unavailable = (unsent = false) =>
  json({ error: "starting", reason: "PlastiCraft is starting or briefly unavailable; try again in a few seconds", starting: true }, 503,
    { "Retry-After": "10", ...(unsent ? { "X-PC-Call": "unsent" } : {}) });

export class PlastiCraftApp extends Container {
  defaultPort = PORT;
  sleepAfter = "20m";
  // the server needs nothing outside: the demo's data are synthetic and in the image
  enableInternet = false;

  constructor(ctx, env) {
    super(ctx, env);
    if (env.SLEEP_AFTER) this.sleepAfter = env.SLEEP_AFTER;
    // the token the container is started with and every forwarded call carries (it answers nothing without it); kept,
    // so that a container started before this object was last evicted still takes it
    ctx.blockConcurrencyWhile(async () => {
      let token = await ctx.storage.get("token");
      if (!token) {
        token = randomToken();
        await ctx.storage.put("token", token);
      }
      this.token = token;
      this.envVars = {
        PLASTICRAFT_GATEWAY_TOKEN: token,
        PLASTICRAFT_DEMO: String(env.PLASTICRAFT_DEMO ?? "1"),
        ...(env.PLASTICRAFT_ACCOUNTS ? { PLASTICRAFT_ACCOUNTS: env.PLASTICRAFT_ACCOUNTS } : {}),
      };
    });
  }

  /** Started and found listening by this object, and still running. */
  isUp() {
    return Boolean(this.up && this.ctx.container?.running);
  }

  async fetch(request) {
    const headers = new Headers(request.headers);
    headers.set("X-PC-Gateway", this.token);
    if (!this.isUp()) {
      try {
        await this.startAndWaitForPorts({ ports: PORT, cancellationOptions: START });
        this.up = true;
      } catch (err) {
        this.up = false;
        console.error("start", err?.message || err);
        return unavailable(true);
      }
    }
    let res;
    try {
      res = await this.containerFetch(new Request(request, { headers }), PORT);
    } catch (err) {
      this.up = false; // it went away under the call: the next one starts it again
      throw err;
    }
    if (res.status >= 500 && !(res.headers.get("Content-Type") || "").includes("json")) { // not the server's own answer
      this.up = false;
      return unavailable();
    }
    return res;
  }

  onStop() {
    this.up = false; // asleep, or stopped: the next call starts it again
  }

  onError(error) {
    this.up = false;
    console.error("container", error?.message || error);
  }
}

// this instance's memory of the sessions it asked the console about (gate.js, signedIn)
const sessions = new Map();

/** The call, to the one container (created near the first caller, where it then stays). */
async function forward(request, env) {
  try {
    const stub = env.APP.get(env.APP.idFromName("main"), env.LOCATION_HINT ? { locationHint: env.LOCATION_HINT } : undefined);
    return await stub.fetch(request);
  } catch (err) {
    const message = String(err?.message || err);
    console.error("app", message);
    if (/containers have not been enabled/i.test(message)) {
      return json({ error: "unavailable", reason: "this deployment has no container for the API yet" }, 503, { "X-PC-Call": "unsent" });
    }
    return unavailable();
  }
}

export default {
  fetch(request, env) {
    return route(request, env, { sessions, forward: (req) => forward(req, env) });
  },
};
