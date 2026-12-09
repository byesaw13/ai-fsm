/**
 * Validation rules for dynamically registered clients (RFC 7591) and for
 * matching a requested redirect_uri against the registered ones (OAuth 2.1).
 */

const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 2000;
const MAX_NAME_LENGTH = 64;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Audit client names that only the service login may use. */
const RESERVED_SLUGS = new Set(["dovetails-os"]);

function isLoopback(url: URL): boolean {
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * A redirect URI is acceptable to register when it is https, or http on a
 * loopback host (native apps, OAuth 2.1 8.4.2), with no fragment and no
 * userinfo. Returns an error message, or null when it is fine.
 */
export function redirectUriProblem(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return "redirect_uri must be a string";
  if (raw.length > MAX_REDIRECT_URI_LENGTH) return "redirect_uri is too long";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "redirect_uri is not a valid URL";
  }
  if (raw.includes("#") || url.hash) return "redirect_uri must not contain a fragment";
  if (url.username || url.password) return "redirect_uri must not contain credentials";
  if (url.protocol === "https:" && url.hostname) return null;
  if (isLoopback(url)) return null;
  return "redirect_uri must use https (or http on localhost / 127.0.0.1 / [::1])";
}

/** Check the whole redirect_uris list: 1-5 valid, de-duplicated URIs. */
export function validateRedirectUris(
  raw: unknown,
): { ok: true; uris: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: "redirect_uris is required" };
  if (raw.length > MAX_REDIRECT_URIS) {
    return { ok: false, error: `at most ${MAX_REDIRECT_URIS} redirect_uris are allowed` };
  }
  for (const uri of raw) {
    const problem = redirectUriProblem(uri);
    if (problem) return { ok: false, error: problem };
  }
  return { ok: true, uris: [...new Set(raw as string[])] };
}

/**
 * The redirect to keep for the consent form, the authorization code, and the
 * browser callback. Exact string match wins. For http loopback (OAuth 2.1
 * 8.4.2) the port may differ, and localhost, 127.0.0.1, and [::1] are the
 * same host: Next.js rewrites the first 127.0.0.1 in the authorize URL to
 * localhost before the route handler reads it, so a client that registered
 * 127.0.0.1 would otherwise be rejected. The returned string uses the
 * registered host and the requested port, which is what the native app sends
 * again at the token endpoint. Path and query stay exact. https stays exact.
 */
export function canonicalRedirectUri(registered: readonly string[], requested: string): string | null {
  if (registered.includes(requested)) return requested;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return null;
  }
  if (!isLoopback(req) || req.username || req.password || requested.includes("#")) return null;
  const matches: URL[] = [];
  for (const candidate of registered) {
    let reg: URL;
    try {
      reg = new URL(candidate);
    } catch {
      continue;
    }
    if (!isLoopback(reg) || reg.pathname !== req.pathname || reg.search !== req.search) continue;
    matches.push(reg);
  }
  // Keep the requested host when it was registered (a client may register both
  // 127.0.0.1 and [::1]); rewrite the host only when none matches.
  const reg = matches.find((m) => m.hostname === req.hostname) ?? matches[0];
  if (!reg) return null;
  const host = reg.hostname.startsWith("[") || !reg.hostname.includes(":") ? reg.hostname : `[${reg.hostname}]`;
  return `http://${host}${req.port ? `:${req.port}` : ""}${reg.pathname}${reg.search}`;
}

/** True when canonicalRedirectUri accepts the requested redirect. */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  return canonicalRedirectUri(registered, requested) !== null;
}

/**
 * Display name and audit slug for a registering client. The name is shown on
 * the consent page and in Settings; the slug ("claude", "chatgpt") becomes
 * AuthSession.client and audit_log.client. Missing name: the redirect host.
 */
export function clientNames(
  rawName: unknown,
  redirectUri: string,
): { ok: true; name: string; slug: string } | { ok: false; error: string } {
  let name: string;
  if (rawName === undefined || rawName === null || rawName === "") {
    name = new URL(redirectUri).hostname;
  } else if (typeof rawName !== "string") {
    return { ok: false, error: "client_name must be a string" };
  } else {
    name = rawName.replace(/[\p{C}]/gu, "").replace(/\s+/g, " ").trim();
  }
  if (name.length === 0) return { ok: false, error: "client_name is empty" };
  if (name.length > MAX_NAME_LENGTH) {
    return { ok: false, error: `client_name must be at most ${MAX_NAME_LENGTH} characters` };
  }
  const slug =
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32)
      .replace(/-+$/g, "") || "oauth-app";
  if (RESERVED_SLUGS.has(slug)) return { ok: false, error: "client_name is reserved" };
  return { ok: true, name, slug };
}
