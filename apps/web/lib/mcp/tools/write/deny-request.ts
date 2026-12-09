import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  approval_id: z.string().uuid().describe("The approval_id the risky tool returned"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { approval_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/approvals/${approval_id}/deny`, {}, { plainConflict: true });
  return { approval: (json as { data: unknown }).data };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "deny_request",
  title: "Deny a request",
  description:
    "Deny (cancel) a waiting approval request, for example when the owner changes their mind. Nothing it asked for happens. No code needed.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/approvals/:id/deny"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
