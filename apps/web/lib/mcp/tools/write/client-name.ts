import type { Session } from "../types";

/** The MCP caller's client name; authenticateMcp always sets one. */
export function clientOf(ctx: Session): string {
  if (!ctx.client) throw new Error("MCP session is missing its caller name");
  return ctx.client;
}
