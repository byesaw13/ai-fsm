import { publicBaseUrl } from "@/lib/mcp/oauth/config";
import { authenticateClient, notConfigured, oauthError, oauthJson, preflight, readForm, single } from "@/lib/mcp/oauth/http";
import { revokeClientToken } from "@/lib/mcp/oauth/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * RFC 7009 token revocation, for an app signing itself out (TASK-261).
 * Revokes the token's whole family. Answers 200 for unknown tokens too.
 */
export async function POST(req: Request): Promise<Response> {
  if (!publicBaseUrl(req)) return notConfigured();
  const form = await readForm(req);
  if (!form) return oauthError("invalid_request", "Send application/x-www-form-urlencoded parameters");
  const client = await authenticateClient(req, form);
  if (client instanceof Response) return client;
  const token = single(form, "token");
  if (!token || token === "duplicate") return oauthError("invalid_request", "token is required");
  await revokeClientToken(token, client.id);
  return oauthJson({});
}

export const OPTIONS = preflight;
