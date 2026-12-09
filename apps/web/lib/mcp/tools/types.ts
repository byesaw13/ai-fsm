import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";
import type { AuthSession } from "../../auth/middleware";

/** Why a write tool needs owner approval before it acts. */
export type RiskKind = "customer_send" | "pricing" | "delete";

/** What the owner sees when a risky write is filed for approval. */
export interface ApprovalSummary {
  title: string;
  body: string;
  entity_type: string;
  entity_id: string | null;
}

/**
 * The resolved owner/admin identity a tool runs as. `allowCustomerSend` is set
 * only by the approval executor (lib/approvals/execute.ts), and only for an
 * approved `customer_send` request; callRoute passes it to the loopback call.
 * `approvedRevision` is set only by the executor, to the revision the owner
 * approved: a risky tool passes it to its mutation route, which re-checks it
 * under its own row lock (lib/approvals/revision.ts). Undefined = not set.
 */
export type Session = AuthSession & { allowCustomerSend?: boolean; approvedRevision?: string | null };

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
  /** Client slugs that must not see this tool. */
  hiddenFrom?: string[];
  /**
   * Set when the tool reads through GET /api/v1 routes (callRoute) instead of
   * SQL: it then runs without a DB session, and `exec` throws if used.
   */
  routes?: string[];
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
  /** Client slugs that must not see this tool. */
  hiddenFrom?: string[];
  /** Set when the tool files an owner-approval request instead of acting. */
  risk?: RiskKind;
  /** Required when `risk` is set; may throw ToolUserError. */
  summarize?(ctx: Session, input: unknown): Promise<ApprovalSummary>;
  /** The record's updated_at (ISO), or null if it has none. */
  readRevision?(ctx: Session, input: unknown): Promise<string | null>;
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
  /** Client slugs that must not see this tool. */
  hiddenFrom?: string[];
  run(ctx: Session, input: unknown): Promise<unknown>;
}

export type AnyToolModule = ToolModule | WriteToolModule | PushToolModule;

/**
 * An error the caller may see verbatim (e.g. not found). Any other error is
 * reported as "Internal error (traceId …)" and logged server-side only.
 */
export class ToolUserError extends Error {}
