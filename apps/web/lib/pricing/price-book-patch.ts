/**
 * The cross-field rules for a price-book edit (TASK-261), shared by
 * PATCH /api/v1/price-book/[id] and the update_price_book_item MCP tool's
 * approval summary (so a request bound to fail is refused before it is filed).
 * Returns the refusal message, or null when the merged row is valid.
 */
export function priceBookPatchError(
  old: Record<string, unknown>,
  patch: Record<string, unknown>,
): string | null {
  const next = { ...old, ...patch };
  const num = (v: unknown) => (v == null ? null : Number(v));
  const min = Number(next.price_min_cents);
  const max = num(next.price_max_cents);
  if (max != null && max < min) return "Maximum price cannot be below the minimum price";
  const def = num(next.default_price_cents);
  if (def != null && (def < min || (max != null && def > max))) {
    return "Default price must be within the minimum and maximum price";
  }
  const low = num(next.labor_hours_low);
  const typical = num(next.labor_hours_typical);
  const high = num(next.labor_hours_high);
  if (low != null && high != null && low > high) return "Labor hours low cannot be above high";
  if (typical != null && ((low != null && typical < low) || (high != null && typical > high))) {
    return "Typical labor hours must be within low and high";
  }
  return null;
}
