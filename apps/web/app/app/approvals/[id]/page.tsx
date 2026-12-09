import { randomUUID } from "node:crypto";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { PageContainer } from "@/components/ui";
import { getApproval } from "@/lib/approvals/requests";
import { ToolUserError } from "@/lib/mcp/tools/types";
import { ApprovalDetail } from "../ApprovalDetail";

export const dynamic = "force-dynamic";

export default async function ApprovalPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "owner") redirect("/app");

  const { id } = await params;
  let approval;
  try {
    approval = await getApproval({ ...session, traceId: randomUUID() }, id);
  } catch (err) {
    if (err instanceof ToolUserError) notFound();
    throw err;
  }
  return (
    <PageContainer>
      <ApprovalDetail approval={approval} />
    </PageContainer>
  );
}
