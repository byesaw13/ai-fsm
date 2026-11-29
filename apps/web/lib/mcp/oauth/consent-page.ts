/**
 * The consent and error pages for /api/oauth/authorize. Plain server-rendered
 * HTML (no client JS), so the page carries its own tight CSP: no scripts, and
 * form-action limited to this origin plus the app's own redirect origin (the
 * approve POST answers with a redirect there, which form-action also governs).
 */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE = `
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f4ef;color:#1f2933}
main{max-width:28rem;margin:10vh auto;padding:2rem;background:#fff;border-radius:12px;box-shadow:0 1px 4px rgba(0,0,0,.08)}
h1{font-size:1.25rem;margin:0 0 1rem}
p{line-height:1.5}
.host{font-family:ui-monospace,monospace;background:#f1efe9;padding:.1rem .35rem;border-radius:4px}
.actions{display:flex;gap:.75rem;margin-top:1.5rem}
button{flex:1;padding:.7rem 1rem;border-radius:8px;border:1px solid #c9c4b8;font-size:1rem;cursor:pointer;background:#fff}
button.approve{background:#2f5d50;border-color:#2f5d50;color:#fff}
`;

function securityHeaders(formActionOrigin: string | null): Record<string, string> {
  const formAction = formActionOrigin ? `'self' ${formActionOrigin}` : "'self'";
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    // same-origin, not no-referrer: under no-referrer browsers send
    // `Origin: null` on the consent POST. Nothing leaks to the app's origin.
    "Referrer-Policy": "same-origin",
    "Content-Security-Policy": [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      `form-action ${formAction}`,
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; "),
  };
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main>${body}</main></body></html>`;
}

export function consentPage(input: {
  clientName: string;
  redirectUri: string;
  userLabel: string;
  action: string;
  fields: Record<string, string>;
  csrf: string;
}): Response {
  const redirect = new URL(input.redirectUri);
  const hidden = Object.entries(input.fields)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join("");
  const body = `
<h1>Connect ${escapeHtml(input.clientName)} to Dovetails?</h1>
<p><strong>${escapeHtml(input.clientName)}</strong> wants to use Dovetails as
<strong>${escapeHtml(input.userLabel)}</strong>: read customers, jobs, estimates,
invoices and payments, and ask before any change.</p>
<p>After you approve, you return to <span class="host">${escapeHtml(redirect.host)}</span>.
Only approve if you just started connecting this app.</p>
<p>You can disconnect it any time in Settings → Connected apps.</p>
<form method="post" action="${escapeHtml(input.action)}">
${hidden}<input type="hidden" name="csrf_token" value="${escapeHtml(input.csrf)}">
<div class="actions">
<button type="submit" name="decision" value="deny">Cancel</button>
<button type="submit" name="decision" value="approve" class="approve">Approve</button>
</div></form>`;
  return new Response(page("Connect an app", body), {
    status: 200,
    headers: securityHeaders(redirect.origin),
  });
}

export function errorPage(status: number, message: string): Response {
  const body = `<h1>Can't connect this app</h1><p>${escapeHtml(message)}</p>`;
  return new Response(page("Can't connect", body), { status, headers: securityHeaders(null) });
}
