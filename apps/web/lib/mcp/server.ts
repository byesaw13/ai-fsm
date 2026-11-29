import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { withDbSession } from "../db";
import { logger } from "../logger";
import type { Executor, Session } from "./tools/types";
import { tools } from "./tools";

/**
 * Run `fn` in a read-only, RLS-scoped transaction as `session`. Two guards back
 * the read-tool contract: `withDbSession` sets the app.current_* vars the RLS
 * policies read, and `transaction_read_only` makes Postgres reject any write.
 */
export async function withReadOnlySession<T>(
  session: Session,
  fn: (exec: Executor) => Promise<T>,
): Promise<T> {
  return withDbSession(session, async (client) => {
    await client.query("SET LOCAL transaction_read_only = on");
    return fn({
      async query<R extends Record<string, unknown>>(text: string, params?: unknown[]) {
        const result = await client.query<R>(text, params);
        return { rows: result.rows };
      },
    });
  });
}

/**
 * An MCP server bound to one authenticated owner session, with every tool in
 * `tools/index.ts`. Tool errors come back as `isError` results, not crashes.
 */
export function createMcpServer(session: Session): McpServer {
  const server = new McpServer({ name: "dovetails-fsm", version: "0.1.0" });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputShape,
        annotations: tool.annotations,
      },
      async (args) => {
        try {
          const result = await withReadOnlySession(session, (exec) => tool.run(exec, session, args));
          return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          logger.error("mcp tool failed", err, { tool: tool.name, client: session.client, traceId: session.traceId });
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }],
            isError: true,
          };
        }
      },
    );
  }
  return server;
}
