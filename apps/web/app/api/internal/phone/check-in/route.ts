/**
 * POST /api/internal/phone/check-in — the Dovetails Phone app says it is awake
 * (TASK-260). Feeds the "Business phone is offline" alert. Returns how many
 * texts are waiting so the app can pull them at once.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import {
  findDeviceIdByLabel,
  getOwnerContext,
  pendingOutboxCount,
  recordDeviceCheckIn,
} from "@/lib/db/phone";
import { phoneAppAuthorized } from "@/lib/phone-app/ingest";
import { readJsonCapped } from "@/lib/http/body";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  device_id: z.string().min(1).max(100),
  label: z.string().max(100).optional().nullable(),
  app_version: z.string().max(40).optional().nullable(),
  status: z.record(z.string(), z.unknown()).optional(),
});

/**
 * GET /api/internal/phone/check-in?label=<phone model> — on first setup the app
 * asks whether the server already knows this phone, and reuses its device id
 * (see findDeviceIdByLabel). Returns { device_id: string | null }.
 */
export async function GET(req: NextRequest) {
  if (!phoneAppAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const label = req.nextUrl.searchParams.get("label")?.trim() ?? "";
  if (!label || label.length > 100) {
    return NextResponse.json({ error: "Validation failed" }, { status: 400 });
  }
  try {
    const { accountId } = await getOwnerContext();
    return NextResponse.json({ device_id: await findDeviceIdByLabel(accountId, label) });
  } catch (err) {
    logger.error("phone device lookup failed", err as Error);
    return NextResponse.json({ error: "Lookup failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!phoneAppAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const read = await readJsonCapped(req);
  if (!read.ok && read.status === 413) return NextResponse.json({ error: "Request too large" }, { status: 413 });
  const parsed = bodySchema.safeParse(read.ok ? read.value : null);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed" }, { status: 400 });
  }
  try {
    const { accountId } = await getOwnerContext();
    await recordDeviceCheckIn(accountId, {
      deviceId: parsed.data.device_id,
      label: parsed.data.label,
      appVersion: parsed.data.app_version,
      status: parsed.data.status,
    });
    const pending = await pendingOutboxCount(accountId);
    return NextResponse.json({ ok: true, server_time: new Date().toISOString(), pending });
  } catch (err) {
    logger.error("phone check-in failed", err as Error);
    return NextResponse.json({ error: "Check-in failed" }, { status: 500 });
  }
}
