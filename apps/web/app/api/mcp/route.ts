import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateMcp } from "@/lib/mcp/auth";
import { createMcpServer } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * MCP front desk (TASK-261): streamable HTTP, stateless. Each POST gets a
 * fresh server bound to the caller's owner session and answers with JSON, so
 * nothing is kept between requests. Not behind the cookie login; the bearer
 * token is checked here.
 */
export async function POST(req: Request): Promise<Response> {
  const auth = await authenticateMcp(req);
  if (auth instanceof Response) return auth;

  const server = createMcpServer(auth.session);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await server.close();
  }
}

/** Stateless: no server-initiated SSE stream and no session to delete. */
async function notAllowed(req: Request): Promise<Response> {
  const auth = await authenticateMcp(req);
  if (auth instanceof Response) return auth;
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export const GET = notAllowed;
export const DELETE = notAllowed;
