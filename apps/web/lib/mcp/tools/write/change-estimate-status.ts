import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  estimate_id: z.string().uuid(),
  status: z.enum(["expired"]).describe("expired: the customer never answered a sent estimate"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, status } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/estimates/${estimate_id}/transition`, { status });
  return { estimate_id, status: ((json as { data?: Record<string, unknown> }).data ?? {}).status ?? status };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "change_estimate_status",
  title: "Expire an estimate",
  description:
    "Mark a sent estimate expired when the customer never answered. Approve or decline with record_customer_decision; sending goes through the owner's approval. Nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/estimates/:id/transition"],
  run,
};

export default tool;
