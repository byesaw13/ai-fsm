import { createHash, randomInt, timingSafeEqual } from "node:crypto";

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** A fresh 6-digit approval code and its SHA-256 hex hash. Only the hash is stored. */
export function newApprovalCode(): { code: string; hash: string } {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  return { code, hash: sha256(code) };
}

/** Constant-time check of a typed code against a stored hash. */
export function codeMatches(code: string, hash: string): boolean {
  const a = Buffer.from(sha256(code), "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
