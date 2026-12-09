import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  approval_id: z.string().uuid().describe("The approval_id the risky tool returned"),
  code: z.string().regex(/^\d{6}$/, "code is 6 digits").describe("The 6-digit code from the owner's phone notification"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { approval_id, code } = schema.parse(input);
  // The route runs the approved action and returns the request (never its code hash or input).
  const { json } = await callRoute(
    ctx, "POST", `/api/v1/approvals/${approval_id}/approve`, { via: "chat_code", code }, { plainConflict: true },
  );
  return { approval: (json as { data: unknown }).data };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "approve_request",
  title: "Approve a request",
  description:
    "Approve a waiting request with the 6-digit code from the owner's phone notification. Only the owner has the code; never guess or reuse one.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/approvals/:id/approve"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
