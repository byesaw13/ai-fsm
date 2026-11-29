import { randomUUID, timingSafeEqual } from "crypto";
import { roleSchema } from "@ai-fsm/domain";
import { queryOne } from "../db";
import type { AuthSession } from "./middleware";

type OwnerRow = {
  id: string;
  account_id: string;
  role: string;
  [key: string]: unknown;
};

function tokensMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Resolve a DovetailsOS / MCP service-token request to the owner session.
 * Returns null unless `Authorization: Bearer <DOVETAILS_OS_SERVICE_TOKEN>`
 * matches; an unset or empty env var never matches.
 */
export async function resolveServiceSession(
  req: Request,
  traceId: string,
): Promise<AuthSession | null> {
  const expected = process.env.DOVETAILS_OS_SERVICE_TOKEN ?? "";
  if (!expected) return null;

  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/i.exec(header);
  if (!match || !tokensMatch(match[1], expected)) return null;

  const email = process.env.DOVETAILS_MCP_USER_EMAIL?.trim();
  if (!email) throw new Error("DOVETAILS_MCP_USER_EMAIL is not set");

  const user = await queryOne<OwnerRow>(
    `SELECT id, account_id, role FROM users WHERE lower(email) = lower($1)`,
    [email],
  );
  if (!user) throw new Error(`No user found for ${email}`);

  const role = roleSchema.safeParse(user.role);
  if (!role.success || (role.data !== "owner" && role.data !== "admin")) {
    throw new Error("MCP owner must be owner/admin");
  }

  const client = req.headers.get("x-mcp-client")?.trim();
  return {
    userId: user.id,
    accountId: user.account_id,
    role: role.data,
    traceId: client ? `mcp:${client}:${randomUUID()}` : traceId,
  };
}
