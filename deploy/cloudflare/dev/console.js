// A stand-in for the TaoChronos console, for dev.sh only: one account (any address; the password "correct horse
// battery staple", or the emailed code 123456), the console's origin check, and its answers' shapes — enough to try
// the sign-in page and the gate on this machine. The real console is psknlr/TaoChronos's rust/platform/console.
const ORIGIN = "http://localhost:8787";
const TOKEN = "D".repeat(43);
const USER = "usr_0000000000000000000000dev0";
const PASSWORD = "correct horse battery staple";
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
const session = (extra = {}) => json(extra, 200, { "Set-Cookie": `__Host-tcs=${TOKEN}; Path=/; Secure; HttpOnly; SameSite=Lax` });

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const signedIn = (request.headers.get("Cookie") || "").includes(`__Host-tcs=${TOKEN}`);
    if (request.method === "POST" && request.headers.get("Origin") !== ORIGIN) return json({ error: "origin" }, 403);
    const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
    switch (url.pathname) {
      case "/auth/config":
        return json({ registration: "off", turnstile: null, rp_id: "localhost", password: { least: 15, most: 128 } });
      case "/auth/me":
        return signedIn ? json({ user: USER, address: "reader@example.org", locale: "en", password: true, passkeys: 0, method: "password" })
          : json({ error: "session" }, 401);
      case "/auth/password/signin":
        return body.password === PASSWORD ? session() : json({ error: "password", left: 4, retry: null }, 401);
      case "/auth/signin/start":
        return json({ flow: "dev-flow", resend: Date.now() + 30_000 });
      case "/auth/flow/resend":
        return json({ resend: Date.now() + 30_000 });
      case "/auth/flow/verify":
        return String(body.code || "").replace(/\D/g, "") === "123456" ? session() : json({ error: "code", left: 2 }, 400);
      case "/auth/passkey/options":
        return json({ error: "passkey_unknown" }, 400);
      case "/account/password":
        return signedIn ? json({}) : json({ error: "session" }, 401);
      case "/auth/signout":
        return json({}, 200, { "Set-Cookie": "__Host-tcs=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0" });
      default:
        return json({ error: "not_found" }, 404);
    }
  },
};
