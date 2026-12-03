/** Escape text for HTML element content and quoted attribute values. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A copy of template data with every string field HTML-escaped. Every *Html
 * template starts with this, so a customer-supplied name, note, job title or
 * address can never become markup (the public booking form lets anyone send
 * a confirmation email to any address). Plain-text templates use the raw data.
 */
export function escapeFields<T extends object>(data: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    out[key] = typeof value === "string" ? escapeHtml(value) : value;
  }
  return out as T;
}
