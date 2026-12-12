/**
 * POST /api/internal/place-sync — look up map points for customer properties
 * and street addresses / business names for truck stops (OpenStreetMap). The
 * worker calls this once a minute; it has no internet access, so the lookups
 * run here. Internal-key protected like the other /api/internal routes.
 */
import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { logger } from "@/lib/logger";
import { runPlaceSync, type PlaceSyncResult } from "@/lib/places/sync";

export const dynamic = "force-dynamic";

const KEY = process.env.LOCATION_INTERNAL_KEY;
let running = false;

export async function POST(req: NextRequest) {
  if (!KEY || req.headers.get("x-api-key") !== KEY) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // One run at a time keeps us inside Nominatim's one-request-a-second rule.
  if (running) return NextResponse.json({ ok: true, skipped: "already_running" });
  running = true;
  try {
    const accounts = await query<{ id: string }>(`SELECT id FROM accounts ORDER BY created_at`);
    const results: Array<{ account_id: string } & PlaceSyncResult> = [];
    for (const { id } of accounts) {
      results.push({ account_id: id, ...(await runPlaceSync(id)) });
    }
    return NextResponse.json({ ok: true, results });
  } catch (error) {
    logger.error("POST /api/internal/place-sync error", error);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  } finally {
    running = false;
  }
}
