"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast";

export interface GmailStatus {
  configured: boolean;
  email: string | null;
  status: "connected" | "error" | "disconnected";
  statusDetail: string | null;
  lastCheckedAt: string | null;
  /** Message from a failed connect attempt (?gmail_error=). */
  connectError?: string | null;
  /** True when landing back from the Google round trip (opens the Company tab). */
  returnedFromGoogle?: boolean;
}

const MAILBOX = "nicolasgaron@mydovetails.com";

export function GmailPanel({ initial }: { initial: GmailStatus }) {
  const router = useRouter();
  const { success, error } = useToast();
  const [busy, setBusy] = useState(false);
  const connected = initial.status !== "disconnected" && !!initial.email;

  async function disconnect() {
    setBusy(true);
    try {
      const res = await fetch("/api/gmail/connect", { method: "DELETE" });
      if (!res.ok) {
        error("Could not disconnect Gmail");
        return;
      }
      success("Gmail disconnected");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (!initial.configured) {
    return (
      <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--fg-muted)" }} data-testid="gmail-status">
        Gmail is not configured. Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET on the server.
      </p>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="gmail-panel">
      {initial.connectError && (
        <p className="error-inline" role="alert">{initial.connectError}</p>
      )}
      <div data-testid="gmail-status" style={{ fontSize: "var(--text-sm)" }}>
        <strong>
          {connected
            ? initial.status === "error" ? "Connection error" : "Connected"
            : "Disconnected"}
        </strong>
        {connected && <span> - {initial.email}</span>}
        {connected && (
          <div style={{ color: "var(--fg-muted)", fontSize: "var(--text-xs)" }}>
            Last sync: {initial.lastCheckedAt ? new Date(initial.lastCheckedAt).toLocaleString() : "never"}
          </div>
        )}
        {initial.statusDetail && (
          <div className="error-inline" role="alert">{initial.statusDetail}</div>
        )}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <a className="btn" href="/api/gmail/connect" data-testid="gmail-connect">
          {connected ? "Reconnect" : "Connect"} {MAILBOX}
        </a>
        {connected && (
          <button type="button" className="btn" onClick={disconnect} disabled={busy} data-testid="gmail-disconnect">
            Disconnect
          </button>
        )}
      </div>
    </div>
  );
}
