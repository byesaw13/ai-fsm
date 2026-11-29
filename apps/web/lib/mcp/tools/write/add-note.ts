import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callInternalApi } from "../../internal-api";
import { clientOf } from "./client-name";

const inputShape = {
  property_id: z.string().uuid().describe("Property UUID (notes live on the property's permanent record)"),
  body: z.string().describe("The note, up to 4000 characters"),
  visit_id: z.string().uuid().optional().describe("Visit the note came from"),
  pinned: z.boolean().optional(),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { property_id, ...rest } = schema.parse(input);
  const { json } = await callInternalApi(
    clientOf(ctx),
    "POST",
    `/api/v1/properties/${property_id}/notes`,
    { ...rest, source: "office" },
    { traceId: ctx.traceId },
  );
  const note = (json as { data: Record<string, unknown> }).data;
  return { note_id: note.id, property_id, pinned: note.pinned, created_at: note.created_at };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "add_note",
  title: "Add property note",
  description:
    "Add an office note to a property's record through ai-fsm's property notes route (audit logged). Internal only; the customer never sees it.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/properties/:id/notes"],
  run,
};

export default tool;
