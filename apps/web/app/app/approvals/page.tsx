import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { PageContainer, PageHeader } from "@/components/ui";
import { listApprovals } from "@/lib/approvals/requests";
import { ApprovalList } from "./ApprovalList";

export const dynamic = "force-dynamic";

/** Owner-only: AI-requested risky actions waiting for approval, then the last 20 decided (TASK-267). */
export default async function ApprovalsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "owner") redirect("/app");

  const rows = await listApprovals({ ...session, traceId: randomUUID() }); // newest first
  const isOpen = (s: string) => s === "pending" || s === "locked";
  return (
    <PageContainer>
      <PageHeader title="Approvals" subtitle="Actions an AI app wants to take, waiting on you." />
      <ApprovalList
        pending={rows.filter((r) => isOpen(r.status))}
        decided={rows.filter((r) => !isOpen(r.status)).slice(0, 20)}
      />
    </PageContainer>
  );
}
