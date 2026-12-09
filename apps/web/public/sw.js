// Minimal service worker for Dovetails FSM.
//
// Scope: installability only. Chromium gates the install prompt on the presence
// of a service worker with a fetch handler; this provides exactly that and
// nothing more. There is deliberately NO caching / offline strategy yet — every
// request goes straight to the network (see TASK-020 / EPIC-005). Add a cache
// here only when a real offline requirement exists.

self.addEventListener("install", () => {
  // Activate this worker immediately on first install.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Take control of open clients without requiring a reload.
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Pass-through: network only. Present so the app is installable.
  event.respondWith(fetch(event.request));
});

// --- Web Push (TASK-118) -----------------------------------------------------
// The web tier sends a JSON body shaped by lib/push/payload.ts:
//   { title, body, tag, data: { url, approvalId? }, actions? }
// Approval pushes carry approve/deny actions; see notificationclick below.

self.addEventListener("push", (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch {
    msg = { title: "Dovetails", body: event.data ? event.data.text() : "" };
  }
  const title = msg.title || "Dovetails";
  const approvalId = (msg.data && msg.data.approvalId) || undefined;
  event.waitUntil(
    self.registration.showNotification(title, {
      body: msg.body || "",
      tag: msg.tag || undefined,
      data: { url: (msg.data && msg.data.url) || "/", approvalId: approvalId },
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      ...(approvalId ? { actions: msg.actions || [], requireInteraction: true } : {}),
    }),
  );
});

function openOrFocus(url) {
  return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    // Focus an existing tab on the same origin and navigate it; else open one.
    for (const client of clients) {
      if ("focus" in client) {
        client.focus();
        if ("navigate" in client) client.navigate(url).catch(() => {});
        return;
      }
    }
    return self.clients.openWindow(url);
  });
}

// Approve/Deny button: POST to the approvals route. 2xx -> nothing (the server
// pushes the outcome). 401/403 -> open the approval page. Else show the error.
async function decideApproval(id, action) {
  try {
    const res = await fetch("/api/v1/approvals/" + encodeURIComponent(id) + "/" + action, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: '{"via":"notification"}',
    });
    if (res.ok) return;
    if (res.status === 401 || res.status === 403) return openOrFocus("/app/approvals/" + id);
    let message = "Request failed";
    try {
      const j = await res.json();
      const e = j && j.error;
      message = (typeof e === "string" ? e : e && e.message) || message;
    } catch {}
    return self.registration.showNotification("Approval failed", { body: message, icon: "/icons/icon-192.png" });
  } catch {
    return self.registration.showNotification("Approval failed", { body: "Request failed", icon: "/icons/icon-192.png" });
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  if ((event.action === "approve" || event.action === "deny") && data.approvalId) {
    event.waitUntil(decideApproval(data.approvalId, event.action));
    return;
  }
  event.waitUntil(openOrFocus(data.url || "/"));
});
