import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** A fresh 256-bit secret, base64url (43 chars). Codes, tokens, client secrets. */
export function randomSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Codes and tokens are stored only as this hash. */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** RFC 7636 S256: BASE64URL(SHA256(ASCII(code_verifier))). */
export function pkceS256(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/** RFC 7636 4.1: 43-128 unreserved characters. */
export const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
/** An S256 challenge is exactly 43 base64url characters. */
export const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** Our tokens: 43 base64url characters. Anything else is rejected unhashed. */
export const ISSUED_SECRET = /^[A-Za-z0-9_-]{43}$/;

/** Constant-time, length-blind string comparison. */
export function secretsMatch(presented: string, expected: string): boolean {
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

const CSRF_MAX_AGE_SECONDS = 15 * 60;

function csrfMac(secret: string, userId: string, binding: string[], issuedAt: number): string {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["mcp-oauth-consent", userId, issuedAt, ...binding]))
    .digest("base64url");
}

/**
 * CSRF token for the consent form. Bound to the signed-in user and to the
 * exact authorization request (client, redirect URI, PKCE challenge, state),
 * so it cannot be replayed for another user or another request.
 */
export function consentCsrfToken(
  secret: string,
  userId: string,
  binding: string[],
  now = Math.floor(Date.now() / 1000),
): string {
  return `${now}.${csrfMac(secret, userId, binding, now)}`;
}

export function verifyConsentCsrfToken(
  secret: string,
  userId: string,
  binding: string[],
  token: string,
  now = Math.floor(Date.now() / 1000),
): boolean {
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return false;
  const issuedAt = Number(match[1]);
  if (issuedAt > now + 60 || now - issuedAt > CSRF_MAX_AGE_SECONDS) return false;
  return secretsMatch(match[2], csrfMac(secret, userId, binding, issuedAt));
}
