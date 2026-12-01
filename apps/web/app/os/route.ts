import { getSession } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });
}

/**
 * The target of an owner nudge (TASK-263). Behind the normal cookie login, owner
 * role only. Sends the owner on to DovetailsOS with the message id and nothing else.
 */
export async function GET(req: Request): Promise<Response> {
  const m = new URL(req.url).searchParams.get("m") ?? "";
  const session = await getSession();
  if (!session) {
    const self = `/os${UUID.test(m) ? `?m=${m}` : ""}`;
    return redirect(`/login?next=${encodeURIComponent(self)}`);
  }
  if (session.role !== "owner") return new Response("Forbidden", { status: 403 });
  if (!UUID.test(m)) return new Response("Invalid message id", { status: 400 });
  const base = getEnv().DOVETAILS_OS_PUBLIC_URL;
  if (!base) return new Response("DovetailsOS is not connected", { status: 503 });
  return redirect(`${base}/?m=${m.toLowerCase()}`);
}
