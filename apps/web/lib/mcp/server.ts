import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { logger } from "../logger";
import { ZodError } from "zod";
import { createApprovalRequest } from "../approvals/requests";
import { ToolUserError, type Executor, type Session } from "./tools/types";
import { tools } from "./tools";
import { MCP_SCOPE } from "./oauth/config";
import type { AnyToolModule } from "./tools/types";
import { withReadOnlySession } from "./read-session";

export { withReadOnlySession };

/** Stands in for a DB handle in read tools that only call GET /api/v1 routes. */
const NO_DB: Executor = {
  query() {
    throw new Error("this read tool calls /api/v1 routes and has no DB handle");
  },
};

export const DOS_CLIENT = "dovetails-os";

/** The one listing rule: push tools need their `clients` to include the caller; `hiddenFrom` hides a tool. */
export function visibleTools(client: string | undefined): AnyToolModule[] {
  return tools.filter((tool) => {
    if (tool.kind === "push" && !tool.clients.includes(client ?? "")) return false;
    if (tool.hiddenFrom?.includes(client ?? "")) return false;
    return true;
  });
}

/**
 * What a tool error tells the caller: a ToolUserError or bad arguments
 * verbatim, anything else only a trace id (details stay in the server log).
 */
export function toolErrorMessage(err: unknown, traceId: string): string {
  if (err instanceof ToolUserError) return err.message;
  if (err instanceof ZodError) {
    return `Invalid arguments: ${err.issues.map((i) => i.message).join("; ")}`;
  }
  return `Internal error (traceId ${traceId})`;
}

/**
 * The JSON body of an isError tool result. `code` tells a program caller
 * (DovetailsOS) what kind of failure it is: "INTERNAL" means ai-fsm failed
 * (a DB error, an internal route's 5xx) and the same call may work on retry;
 * "TOOL_ERROR" and "INVALID_ARGUMENTS" are answers about the request itself.
 */
export function toolErrorBody(
  err: unknown,
  traceId: string,
): { error: string; code: "TOOL_ERROR" | "INVALID_ARGUMENTS" | "INTERNAL"; traceId?: string } {
  const error = toolErrorMessage(err, traceId);
  if (err instanceof ToolUserError) return { error, code: "TOOL_ERROR" };
  if (err instanceof ZodError) return { error, code: "INVALID_ARGUMENTS" };
  return { error, code: "INTERNAL", traceId };
}

/**
 * An MCP server bound to one authenticated owner session, with every tool in
 * `tools/index.ts` (reads in a read-only session, writes through /api/v1,
 * risky writes filed for owner approval). Tool errors come back as `isError` results, not crashes, and never leak
 * internals (see toolErrorMessage).
 */
export function createMcpServer(session: Session): McpServer {
  const server = new McpServer({ name: "dovetails-fsm", version: "0.1.0" });
  for (const tool of visibleTools(session.client)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputShape,
        annotations: tool.annotations,
        _meta: { securitySchemes: [{ type: "oauth2", scopes: [MCP_SCOPE] }] },
      },
      async (args) => {
        try {
          // Write tools never get a DB handle: they only call /api/v1 routes.
          // A risky write files an owner-approval request instead of acting;
          // its run happens later, in the approval executor.
          let result: unknown;
          if (tool.kind === "write" && tool.risk) result = await createApprovalRequest(session, tool, args);
          else if (tool.kind === "write" || tool.kind === "push") result = await tool.run(session, args);
          else if (tool.routes) result = await tool.run(NO_DB, session, args);
          else result = await withReadOnlySession(session, (exec) => tool.run(exec, session, args));
          // Compact JSON: indentation only costs the model tokens.
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
        } catch (err) {
          const body = toolErrorBody(err, session.traceId);
          if (!(err instanceof ToolUserError)) {
            logger.error("mcp tool failed", err, { tool: tool.name, client: session.client, traceId: session.traceId });
          }
          return {
            content: [{ type: "text" as const, text: JSON.stringify(body) }],
            isError: true,
          };
        }
      },
    );
  }
  return server;
}
