/**
 * Validation rules for dynamically registered clients (RFC 7591) and for
 * matching a requested redirect_uri against the registered ones (OAuth 2.1).
 */

const MAX_REDIRECT_URIS = 5;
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
 * Exact string match against a registered URI. The one exception is OAuth
 * 2.1 8.4.2: for an http loopback URI the port may differ, because a native
 * app picks a free port at run time. Scheme, host, path and query must match.
 */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (!isLoopback(req) || req.hash || req.username || req.password) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return (
        isLoopback(reg) &&
        reg.hostname === req.hostname &&
        reg.pathname === req.pathname &&
        reg.search === req.search
      );
    } catch {
      return false;
    }
  });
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
