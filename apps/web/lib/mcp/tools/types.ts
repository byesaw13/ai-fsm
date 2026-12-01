import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";
import type { AuthSession } from "../../auth/middleware";

/** The resolved owner/admin identity a tool runs as. */
export type Session = AuthSession;

/**
 * Minimal query surface a tool needs. Backed in production by the
 * transaction-scoped client from `withReadOnlySession`; in tests by an
 * in-memory fake. MCP clients never get a raw-SQL passthrough.
 */
export interface Executor {
  query<T extends Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

/**
 * An MCP tool. `inputShape` is a Zod raw shape: the SDK turns it into the
 * tool's JSON Schema and validates inbound args; each `run` re-parses so it is
 * safe to call directly in tests.
 */
export interface ToolModule {
  kind?: "read";
  name: string;
  title: string;
  description: string;
  inputShape: ZodRawShape;
  annotations: ToolAnnotations;
  run(exec: Executor, ctx: Session, input: unknown): Promise<unknown>;
}

/**
 * A write tool. It never touches the database itself: `run` calls ai-fsm's own
 * /api/v1 route handlers (see ../internal-api.ts), so the route's validation,
 * pricing and audit log apply. `routes` lists every path template it may call,
 * so a test can prove none of them sends anything to a customer.
 */
export interface WriteToolModule {
  kind: "write";
  name: string;
  title: string;
  description: string;
  inputShape: ZodRawShape;
  annotations: ToolAnnotations;
  routes: string[];
  run(ctx: Session, input: unknown): Promise<unknown>;
}

/**
 * A push tool: reaches owner users' devices only, never a customer, and is not a
 * business-record write, so it does not go through /api/v1. `run` may open its own
 * DB session (for the audit row) and call the push sender.
 */
export interface PushToolModule {
  kind: "push";
  /** Session clients that may see and call this tool. */
  clients: string[];
  name: string;
  title: string;
  description: string;
  inputShape: ZodRawShape;
  annotations: ToolAnnotations;
  run(ctx: Session, input: unknown): Promise<unknown>;
}

export type AnyToolModule = ToolModule | WriteToolModule | PushToolModule;

/**
 * An error the caller may see verbatim (e.g. not found). Any other error is
 * reported as "Internal error (traceId …)" and logged server-side only.
 */
export class ToolUserError extends Error {}
