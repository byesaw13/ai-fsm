import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { createPortalSession, PORTAL_SESSION_COOKIE } from "@/lib/portal/session";
import { appUrl } from "@/lib/email/mailer";
import { readJsonCapped } from "@/lib/http/body";

const SESSION_DAYS = 30;

// POST: atomically consume the magic link and create a session.
// Called from the /portal/auth/confirm page after explicit user interaction,
// ensuring prefetchers and email scanners never burn the token.
export async function POST(request: NextRequest) {
  const read = await readJsonCapped(request);
  if (!read.ok && read.status === 413) return NextResponse.json({ error: "Request too large" }, { status: 413 });
  const token = read.ok && read.value && typeof read.value === "object" ? (read.value as { token?: unknown }).token : null;

  if (!token) {
    return NextResponse.redirect(new URL("/portal/login?error=invalid", appUrl()));
  }

  const rows = await query<{ client_id: string; portal_token: string }>(
    `UPDATE portal_magic_links ml
     SET used_at = now()
     FROM clients c
     WHERE ml.token = $1
       AND ml.used_at IS NULL
       AND ml.expires_at > now()
       AND ml.pending_email IS NULL
       AND c.id = ml.client_id
     RETURNING ml.client_id::text, c.portal_token::text`,
    [token]
  );

  if (rows.length === 0) {
    return NextResponse.redirect(new URL("/portal/login?error=expired", appUrl()));
  }

  const { client_id, portal_token } = rows[0];
  const sessionToken = await createPortalSession(client_id);

  const response = NextResponse.redirect(new URL(`/portal/${portal_token}`, appUrl()));
  response.cookies.set(PORTAL_SESSION_COOKIE, sessionToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
    path: "/",
  });

  return response;
}
