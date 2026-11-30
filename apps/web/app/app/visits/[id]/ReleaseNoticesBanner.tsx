"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Shown on a visit booked by DovetailsOS or a connected AI app (TASK-261).
 * No booking confirmation or reminder goes to the customer until the owner
 * confirms here.
 */
export function ReleaseNoticesBanner({ visitId }: { visitId: string }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");

  async function confirm() {
    setState("saving");
    try {
      const res = await fetch(`/api/v1/visits/${visitId}/release-notices`, { method: "POST" });
      if (!res.ok) throw new Error(String(res.status));
      router.refresh();
    } catch {
      setState("error");
    }
  }

  return (
    <div className="p7-card" data-testid="visit-notices-held" role="status" style={{ marginBottom: "var(--space-4)" }}>
      <p style={{ margin: 0, fontWeight: 600 }}>Booked by an assistant: the customer has not been told yet.</p>
      <p style={{ margin: "var(--space-1) 0 var(--space-3)", fontSize: "var(--text-sm)" }}>
        No confirmation or reminder goes out until you confirm this visit.
      </p>
      <button
        type="button"
        className="p7-btn p7-btn-primary"
        onClick={confirm}
        disabled={state === "saving"}
        data-testid="visit-release-notices-btn"
      >
        {state === "saving" ? "Confirming…" : state === "error" ? "Failed — tap to retry" : "Confirm & notify customer"}
      </button>
    </div>
  );
}
