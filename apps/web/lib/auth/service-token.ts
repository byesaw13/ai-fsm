import { createHash, randomBytes, timingSafeEqual } from "crypto";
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
 * The only client name a service-token session can have. The token is
 * DovetailsOS's, and /api/mcp hides tools by client name, so a service-token
 * caller may not claim another name (it would see every tool and be named
 * as that app in approval pushes).
 */
export const DEFAULT_SERVICE_CLIENT = "dovetails-os";

/**
 * The caller's audit client name: a valid `x-mcp-client` slug, `fallback`
 * when the header is absent, or null when it is present but malformed.
 */
function clientName(req: Request, fallback: string | null): string | null {
  const header = req.headers.get("x-mcp-client")?.trim();
  if (header === undefined) return fallback;
  return CLIENT_NAME.test(header) ? header : null;
}

/**
 * The owner every service/MCP caller acts as, from DOVETAILS_MCP_USER_EMAIL.
 * Throws when it is unset, matches no user or several, or is not owner/admin.
 */
export async function resolveServiceOwner(traceId: string): Promise<AuthSession> {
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
  return { userId: user.id, accountId: user.account_id, role: role.data, traceId };
}

/**
 * Resolve a DovetailsOS service-token request to /api/mcp to the owner
 * session. Only lib/mcp/auth.ts calls this: /api/v1 routes (requireAuth) do
 * not accept the service token. Returns null unless
 * `Authorization: Bearer <DOVETAILS_OS_SERVICE_TOKEN>` matches (an unset,
 * empty, or under-32-character env var disables the login) and the
 * `x-mcp-client` header is absent or exactly "dovetails-os". `client` is
 * always "dovetails-os". Throws only when the token is valid but the owner is
 * misconfigured.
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

  if (clientName(req, DEFAULT_SERVICE_CLIENT) !== DEFAULT_SERVICE_CLIENT) return null;

  return { ...(await resolveServiceOwner(traceId)), client: DEFAULT_SERVICE_CLIENT };
}

// ── Loopback secret for MCP write tools ─────────────────────────────────────

/** Header carrying the per-process loopback secret (lib/mcp/internal-api.ts). */
export const INTERNAL_SECRET_HEADER = "x-ai-fsm-internal";

const SECRET_KEY = Symbol.for("ai-fsm.internal-api-secret");
type SecretHolder = { [SECRET_KEY]?: string };

/**
 * A random secret generated once per server process and kept on globalThis,
 * so every Next route bundle in the process sees the same value. It never
 * leaves the process: MCP write tools send it to this same server over
 * loopback, and nothing else knows it. A restart makes a new one.
 */
export function internalApiSecret(): string {
  const holder = globalThis as SecretHolder;
  holder[SECRET_KEY] ??= randomBytes(32).toString("hex");
  return holder[SECRET_KEY];
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);

/**
 * True unless the request shows signs of arriving from outside the process
 * host. Next (15.x base-server) fills x-forwarded-for from the socket's remote
 * address when the client sent none; cloudflared sends the visitor's address
 * and cf-connecting-ip. So a loopback call carries either no x-forwarded-for
 * or only loopback addresses, and never cf-connecting-ip.
 */
function looksLoopback(req: Request): boolean {
  if (req.headers.get("cf-connecting-ip")) return false;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded === null) return true;
  return forwarded.split(",").every((part) => LOOPBACK.has(part.trim().toLowerCase()));
}

/**
 * Resolve an MCP write tool's loopback call to an /api/v1 route: the owner
 * session, attributed to the MCP caller's client. Returns null unless the
 * request carries this process's loopback secret, looks loopback-origin and
 * names a valid client. Throws only when the owner is misconfigured.
 */
export async function resolveInternalSession(
  req: Request,
  traceId: string,
): Promise<AuthSession | null> {
  const presented = req.headers.get(INTERNAL_SECRET_HEADER);
  if (!presented || !tokensMatch(presented, internalApiSecret())) return null;
  if (!looksLoopback(req)) return null;
  const client = clientName(req, null);
  if (!client) return null;
  return { ...(await resolveServiceOwner(traceId)), client };
}
