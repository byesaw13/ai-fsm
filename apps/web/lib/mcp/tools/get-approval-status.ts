import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import { callRoute } from "./write/call-route";

const inputShape = {
  approval_id: z.string().uuid().describe("The approval_id a risky tool returned"),
};
const schema = z.object(inputShape);

// Reads GET /api/v1/approvals/:id over loopback (see `routes`), so `exec` is unused.
export async function run(_exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { approval_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "GET", `/api/v1/approvals/${approval_id}`);
  return { approval: (json as { data: unknown }).data };
}

const tool: ToolModule = {
  name: "get_approval_status",
  title: "Approval request status",
  description:
    "One approval request: pending, approved (with the action's result), denied, expired, failed (with the reason) or locked.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  routes: ["GET /api/v1/approvals/:id"],
  run,
};

export default tool;
