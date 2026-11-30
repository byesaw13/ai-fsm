import { createHash, timingSafeEqual } from "crypto";
import { roleSchema } from "@ai-fsm/domain";
import { query } from "../db";
import type { AuthSession } from "./middleware";

type OwnerRow = {
  id: string;
  account_id: string;
  role: string;
};

const MIN_TOKEN_LENGTH = 32;
const CLIENT_NAME = /^[a-z0-9-]{1,32}$/;
let warnedShort = false;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Hash both sides so the comparison is constant-time and length-blind. */
function tokensMatch(presented: string, expected: string): boolean {
  return timingSafeEqual(sha256(presented), sha256(expected));
}

/** The configured service token, or null when the service login is disabled. */
function configuredToken(): string | null {
  const expected = (process.env.DOVETAILS_OS_SERVICE_TOKEN ?? "").trim();
  if (!expected) return null;
  if (expected.length < MIN_TOKEN_LENGTH) {
    if (!warnedShort) {
      warnedShort = true;
      console.warn(
        `DOVETAILS_OS_SERVICE_TOKEN is shorter than ${MIN_TOKEN_LENGTH} characters; service login disabled`,
      );
    }
    return null;
  }
  return expected;
}

/**
 * True when `presented` is the service token. /api/mcp uses it so the service
 * secret is never handed to the OAuth verifier, even when its x-mcp-client
 * header is invalid.
 */
export function isServiceToken(presented: string): boolean {
  const expected = configuredToken();
  return !!expected && tokensMatch(presented, expected);
}

/**
 * Resolve a DovetailsOS / MCP service-token request to the owner session.
 * Returns null unless `Authorization: Bearer <DOVETAILS_OS_SERVICE_TOKEN>`
 * matches (an unset, empty, or under-32-character env var disables the login)
 * and any `x-mcp-client` header is a short lowercase slug. Throws only when
 * the token is valid but the owner is misconfigured.
 */
export async function resolveServiceSession(
  req: Request,
  traceId: string,
): Promise<AuthSession | null> {
  const expected = configuredToken();
  if (!expected) return null;

  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/i.exec(header);
  if (!match || !tokensMatch(match[1], expected)) return null;

  const clientHeader = req.headers.get("x-mcp-client")?.trim();
  if (clientHeader !== undefined && !CLIENT_NAME.test(clientHeader)) return null;

  const email = process.env.DOVETAILS_MCP_USER_EMAIL?.trim();
  if (!email) throw new Error("DOVETAILS_MCP_USER_EMAIL is not set");

  // users has forced RLS; app_login_candidates is the SECURITY DEFINER lookup
  // the runtime role may call before any account context exists (migration 178).
  const matches = await query<OwnerRow>(
    `SELECT id, account_id, role FROM app_login_candidates($1)`,
    [email.toLowerCase()],
  );
  if (matches.length === 0) throw new Error("MCP owner email matches no user");
  if (matches.length > 1) throw new Error("MCP owner email is ambiguous across accounts");
  const user = matches[0];

  const role = roleSchema.safeParse(user.role);
  if (!role.success || (role.data !== "owner" && role.data !== "admin")) {
    throw new Error("MCP owner must be owner/admin");
  }

  return {
    userId: user.id,
    accountId: user.account_id,
    role: role.data,
    traceId,
    ...(clientHeader ? { client: clientHeader } : {}),
  };
}
