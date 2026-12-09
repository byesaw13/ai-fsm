import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import { callRoute } from "./write/call-route";

const inputShape = {
  status: z
    .enum(["pending", "approved", "denied", "expired", "failed", "locked", "all"])
    .default("pending")
    .describe("Which requests (default pending: still waiting for the owner)"),
};
const schema = z.object(inputShape);

// Reads GET /api/v1/approvals over loopback (see `routes`), so `exec` is unused.
export async function run(_exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { status } = schema.parse(input ?? {});
  const query = status === "all" ? "" : `?status=${status}`;
  const { json } = await callRoute(ctx, "GET", `/api/v1/approvals${query}`);
  return { approvals: (json as { data: unknown }).data };
}

const tool: ToolModule = {
  name: "list_approval_requests",
  title: "Approval requests",
  description:
    "Requests waiting for (or decided by) the owner's approval, newest first, at most 100: what each asks, its status, and when it expires.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  routes: ["GET /api/v1/approvals"],
  run,
};

export default tool;
