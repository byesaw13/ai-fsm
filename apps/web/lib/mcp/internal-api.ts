import { ToolUserError } from "./tools/types";
import { INTERNAL_SECRET_HEADER, internalApiSecret, resolveServiceOwner } from "../auth/service-token";
import { EXPECTED_REVISION_HEADER, encodeExpectedRevision } from "../approvals/revision";

/**
 * Write tools call ai-fsm's own /api/v1 route handlers over loopback, so every
 * write gets the route's validation, pricing, RLS session and audit row. The
 * request carries this process's loopback secret (internalApiSecret: random
 * per process, never configured, never sent anywhere but here) and the MCP
 * caller's client name, so the audit row records `client` = the app that
 * asked (dovetails-os, claude, ...). requireAuth accepts that secret only on
 * loopback-looking requests; the DovetailsOS service token itself is not a
 * login on /api/v1.
 *
 * In the garonhome container Next listens on 0.0.0.0:$PORT (Dockerfile:
 * PORT=3000, HOSTNAME=0.0.0.0), so 127.0.0.1:3000 reaches the same server.
 * INTERNAL_API_BASE overrides it.
 *
 * Write tools need DOVETAILS_MCP_USER_EMAIL set even when every caller signs
 * in with OAuth. The routes act as that service owner, so each call first
 * checks that the service owner is in the caller's account and fails closed
 * otherwise.
 */

/** Paths a write tool must never call: anything that reaches a customer. */
export const CUSTOMER_SEND_PATH = /send|sms|email|portal|outbox|customer-report/i;

export type InternalMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export function internalApiBase(): string {
  const configured = process.env.INTERNAL_API_BASE?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  return `http://127.0.0.1:${process.env.PORT?.trim() || "3000"}`;
}

/** The route's own message, plus which fields failed when it says. */
function routeMessage(json: unknown, status: number): string {
  const error = (json as { error?: unknown } | null)?.error;
  if (typeof error === "string") return error;
  const e = (error ?? {}) as { message?: unknown; details?: unknown };
  const message = typeof e.message === "string" && e.message ? e.message : `Request failed (${status})`;
  const detail = describeDetails(e.details);
  return detail ? `${message}: ${detail}` : message;
}

function describeDetails(details: unknown): string {
  if (!details || typeof details !== "object") return "";
  const issues = (details as { issues?: unknown }).issues;
  if (Array.isArray(issues)) {
    return issues
      .map((i: { path?: unknown[]; message?: string }) =>
        [Array.isArray(i.path) && i.path.length ? i.path.join(".") : null, i.message].filter(Boolean).join(" "),
      )
      .filter(Boolean)
      .join("; ");
  }
  // zod flatten().fieldErrors: { field: [messages] }
  return Object.entries(details as Record<string, unknown>)
    .filter(([, v]) => Array.isArray(v) && v.length > 0)
    .map(([k, v]) => `${k} ${(v as string[]).join(", ")}`)
    .join("; ");
}

/**
 * Call an /api/v1 route as the owner, attributed to `client`.
 * A 4xx becomes a ToolUserError with the route's message; a 5xx or a network
 * failure becomes a plain Error (the caller sees only a trace id). A 409 gets a
 * re-read hint unless `plainConflict` (the approvals routes' 409s are final).
 */
export async function callInternalApi(
  client: string,
  method: InternalMethod,
  path: string,
  body: unknown,
  opts: {
    traceId: string; accountId: string; allowCustomerSend?: boolean; plainConflict?: boolean;
    /** The approved revision the route must still see under its lock (lib/approvals/revision.ts). */
    expectedRevision?: string | null;
  },
): Promise<{ status: number; json: unknown }> {
  if (!path.startsWith("/api/v1/") || path.includes("..") || (CUSTOMER_SEND_PATH.test(path) && !opts.allowCustomerSend)) {
    throw new Error(`write tool path not allowed: ${path}`);
  }
  // The route will act as the service owner: refuse unless that owner is in
  // the MCP caller's account (fail closed when it cannot be resolved).
  const owner = await resolveServiceOwner(opts.traceId);
  if (owner.accountId !== opts.accountId) {
    throw new Error("service owner account does not match the MCP caller; write refused");
  }

  const headers: Record<string, string> = {
    [INTERNAL_SECRET_HEADER]: internalApiSecret(),
    "x-mcp-client": client,
    accept: "application/json",
  };
  headers["x-trace-id"] = opts.traceId;
  if (opts.expectedRevision !== undefined) {
    headers[EXPECTED_REVISION_HEADER] = encodeExpectedRevision(opts.expectedRevision);
  }
  // A redirect would mean we are not talking to our own route handler.
  const init: RequestInit = { method, headers, cache: "no-store", redirect: "error" };
  if (method !== "GET") {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body ?? {});
  }

  const res = await fetch(`${internalApiBase()}${path}`, init);
  const json: unknown = await res.json().catch(() => undefined);
  if (res.ok) {
    // 204 No Content (a few delete routes) is the one success with no body.
    if (res.status === 204) return { status: 204, json: null };
    if (json === undefined || json === null) throw new Error(`${method} ${path} returned ${res.status} without JSON`);
    return { status: res.status, json };
  }
  if (res.status === 409 && !opts.plainConflict) {
    throw new ToolUserError(
      `${routeMessage(json, res.status)} (it changed since you read it: read it again, then retry with the new updated_at)`,
    );
  }
  if (res.status >= 400 && res.status < 500) throw new ToolUserError(routeMessage(json, res.status));
  throw new Error(`${method} ${path} failed with ${res.status}`);
}
