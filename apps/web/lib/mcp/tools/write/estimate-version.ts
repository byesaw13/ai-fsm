import { ToolUserError } from "../types";
import { callInternalApi } from "../../internal-api";

/** The estimate's current updated_at, read through GET /api/v1/estimates/[id]. */
export async function currentEstimateVersion(client: string, estimateId: string, traceId: string): Promise<string> {
  const { json } = await callInternalApi(client, "GET", `/api/v1/estimates/${estimateId}`, undefined, { traceId });
  const row = (json as { data?: { updated_at?: string } } | null)?.data;
  if (!row?.updated_at) throw new ToolUserError(`No estimate found with id ${estimateId}`);
  return row.updated_at;
}
