import { logger } from "./logger.js";

/**
 * Customer email sync (TASK-264). The worker has no Google egress and no
 * OAuth/crypto helpers, so it only pokes the web tier, which does the sync.
 * Throttled to once a minute; failures are logged, never thrown.
 */
const MIN_INTERVAL_MS = 60_000;
let lastRunAt = 0;

export function _resetGmailSyncThrottle(): void {
  lastRunAt = 0;
}

export async function maybeRunGmailSync(
  now: number = Date.now(),
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const key = process.env.LOCATION_INTERNAL_KEY;
  if (!key) return;
  if (lastRunAt && now - lastRunAt < MIN_INTERVAL_MS) return;
  lastRunAt = now;
  const base = (process.env.WEB_INTERNAL_URL ?? "http://web:3000").replace(/\/$/, "");
  try {
    const res = await fetchImpl(`${base}/api/internal/gmail-sync`, {
      method: "POST",
      headers: { "x-api-key": key },
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      logger.warn("gmail sync call failed", { status: res.status });
      return;
    }
    const body = (await res.json().catch(() => ({}))) as { logged?: number; skipped?: number };
    if (body.logged) logger.info("gmail sync", { logged: body.logged, skipped: body.skipped ?? 0 });
  } catch (err) {
    logger.warn("gmail sync call failed", { error: (err as Error).message });
  }
}
