/**
 * POST /api/internal/gmail-sync — pull new mail from the connected Gmail
 * mailbox into communications_log. Called by the worker every minute (the
 * worker has no Google egress and no access to the OAuth/crypto helpers), so
 * the sync runs here. Internal-key protected like the other /api/internal routes.
 */
import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { syncGmail } from "@/lib/gmail/sync";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const KEY = process.env.LOCATION_INTERNAL_KEY;

export async function POST(req: NextRequest) {
  if (!KEY || req.headers.get("x-api-key") !== KEY) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const accounts = await query<{ account_id: string }>(
      `SELECT account_id FROM integration_settings WHERE provider = 'gmail' AND enabled = true`,
    );
    let logged = 0;
    let skipped = 0;
    for (const { account_id } of accounts) {
      const r = await syncGmail(account_id);
      logged += r.logged;
      skipped += r.skipped;
    }
    return NextResponse.json({ ok: true, accounts: accounts.length, logged, skipped });
  } catch (error) {
    logger.error("POST /api/internal/gmail-sync error", error);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
