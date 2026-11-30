import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { listConnectedApps } from "@/lib/mcp/oauth/store";
import { PageContainer, PageHeader } from "@/components/ui";
import { ConnectedAppsList } from "./ConnectedAppsList";

export const dynamic = "force-dynamic";

/**
 * Settings → Connected apps (TASK-261): the AI apps (Claude, ChatGPT) the
 * owner approved to use Dovetails through /api/mcp, with last use and a
 * Disconnect button that takes effect on the app's next request. Owner only.
 */
export default async function ConnectedAppsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "owner") redirect("/app/settings");

  const apps = await listConnectedApps(session);
  return (
    <PageContainer>
      <PageHeader
        title="Connected apps"
        subtitle="AI apps you approved to read Dovetails and ask before changes."
      />
      <ConnectedAppsList
        apps={apps.map((a) => ({
          id: a.id,
          name: a.name,
          host: hostOf(a.redirect_uris[0]),
          approvedAt: a.approved_at ? new Date(a.approved_at).toISOString() : null,
          lastUsedAt: a.last_used_at ? new Date(a.last_used_at).toISOString() : null,
        }))}
      />
    </PageContainer>
  );
}

function hostOf(uri: string | undefined): string {
  try {
    return uri ? new URL(uri).host : "";
  } catch {
    return "";
  }
}
