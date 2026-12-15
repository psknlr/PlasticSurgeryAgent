// Where the sign-in page (signin.js) sends a person once signed in: a path on this site only, by default the
// workspace's page. Apart from the page, so that it is tested without a browser (demo/js/signin.test.mjs).

/** The workspace's page. The site's / is the public capture page (deploy/cloudflare); a local server answers both. */
export const WORKSPACE = "/workspace";

/** Where to go once signed in: a path on this site only (never another origin, never this page again), by default
 * the workspace. The workspace's own place (#/run/…) is a fragment the server never sees: the browser keeps it across
 * the redirect to this page, and it goes back with the reader when `next` has none of its own. */
export function nextPath(search = location.search, origin = location.origin, hash = location.hash) {
  const raw = new URLSearchParams(search).get("next") || WORKSPACE;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\") || /[\u0000-\u001f\u007f]/.test(raw)) return WORKSPACE;
  let u;
  try { u = new URL(raw, origin); } catch { return WORKSPACE; }
  if (u.origin !== origin || u.pathname === "/signin" || u.pathname.startsWith("/auth/") || u.pathname.startsWith("/account/")) return WORKSPACE;
  return u.pathname + u.search + (u.hash || (/^#\/[\w\-/.%]*$/.test(hash) ? hash : ""));
}
