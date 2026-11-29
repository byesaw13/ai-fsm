import { ToolUserError, type Session } from "../types";
import { callRoute } from "./call-route";

/**
 * Read the estimate through GET /api/v1/estimates/[id] before a PATCH.
 * The PATCH route recomputes tax from `tax_rate` and treats a missing one as
 * 0 (estimates store no rate), so a taxed estimate must be sent its rate.
 */
export async function guardEstimatePatch(ctx: Session, estimateId: string, taxRate: number | undefined): Promise<void> {
  const { json } = await callRoute(ctx, "GET", `/api/v1/estimates/${estimateId}`);
  const est = (json as { data?: { tax_cents?: number | string } }).data;
  if (!est) throw new ToolUserError(`No estimate found with id ${estimateId}`);
  if (Number(est.tax_cents ?? 0) > 0 && taxRate === undefined) {
    throw new ToolUserError("This estimate is taxed; pass tax_rate (percent) so its tax is kept");
  }
}

/** The updated_at a caller must pass back: the version it read. */
export const UPDATED_AT_DESCRIPTION =
  "The estimate's updated_at as you last read it (list_open_estimates, create_draft_estimate or the previous write). If it changed since, the write is refused instead of overwriting the newer edit.";
