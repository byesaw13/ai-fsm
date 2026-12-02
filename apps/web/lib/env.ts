import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  /**
   * AUTH_SECRET must be at least 32 characters.
   * Generate with: openssl rand -hex 32
   */
  AUTH_SECRET: z
    .string()
    .min(32, "AUTH_SECRET must be at least 32 characters — generate with: openssl rand -hex 32"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /**
   * Paperless-ngx integration — optional.
   * If omitted, the document panel degrades gracefully (shows cached link
   * metadata only; live Paperless search/fetch is disabled).
   *
   * PAPERLESS_URL: base URL of your Paperless-ngx instance
   *   e.g. http://192.168.1.10:8000
   * PAPERLESS_API_TOKEN: API token from Paperless Settings → API Authentication
   */
  PAPERLESS_URL: z.string().url().optional(),
  PAPERLESS_API_TOKEN: z.string().optional(),
  /**
   * Homebox integration — optional.
   * If omitted, the asset panel degrades gracefully (cached data only).
   *
   * HOMEBOX_URL: base URL of your Homebox instance
   *   e.g. http://172.20.0.1:3100
   * HOMEBOX_USER: Homebox login email
   * HOMEBOX_PASSWORD: Homebox login password
   */
  HOMEBOX_URL: z.string().url().optional(),
  HOMEBOX_USER: z.string().optional(),
  HOMEBOX_PASSWORD: z.string().optional(),
  // Secrets at rest (Square access token / webhook signing key). Required to
  // store payment-provider credentials in Settings → Payments.
  APP_ENCRYPTION_KEY: z.string().optional(),
  // Optional fallback for the Square webhook notification URL (normally set in
  // Settings → Payments). Card payments use Square; Stripe has been archived.
  SQUARE_WEBHOOK_URL: z.string().url().optional(),
  /**
   * Account used by the public booking page when unauthenticated customers
   * submit intake requests.
   */
  BOOKING_ACCOUNT_ID: z.string().uuid().optional(),
  /**
   * Rebuild mydovetails.com when the business card changes (TASK-177).
   * Fine-grained GitHub token on the site repo with Contents read/write.
   * Unset = saves still work; the site picks them up on its next deploy.
   */
  SITE_REBUILD_GITHUB_TOKEN: z.string().optional(),
  SITE_REBUILD_REPO: z.string().optional(),
  /**
   * Web Push (VAPID) — optional. If any is unset, push degrades gracefully:
   * the public-key endpoint returns none, the client can't subscribe, and
   * sends are a no-op. Generate a keypair once with:
   *   npx web-push generate-vapid-keys
   * VAPID_SUBJECT is a mailto: or https: contact URL required by the spec.
   */
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  /**
   * Public origin of this app as connector apps reach it (e.g. the Cloudflare
   * Tunnel hostname), with no path: https://fsm.example.com. Used for the MCP
   * OAuth issuer, endpoints and resource URLs, never request headers. Unset in
   * production = MCP OAuth is off (connector sign-in answers 503).
   */
  MCP_PUBLIC_BASE_URL: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z
      .string()
      .url()
      .refine((v) => {
        const u = new URL(v);
        return (
          (u.protocol === "https:" || u.protocol === "http:") &&
          (u.pathname === "/" || u.pathname === "") &&
          !u.search &&
          !u.hash &&
          !u.username &&
          !u.password
        );
      }, "MCP_PUBLIC_BASE_URL must be an http(s) origin with no path, e.g. https://fsm.example.com")
      .transform((v) => new URL(v).origin)
      .optional(),
  ),
  /**
   * Google OAuth client for connecting the business Gmail mailbox read-only.
   * Both unset = the Gmail panel says "not configured".
   */
  GOOGLE_OAUTH_CLIENT_ID: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().optional(),
  ),
  GOOGLE_OAUTH_CLIENT_SECRET: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().optional(),
  ),
  /**
   * Public origin of DovetailsOS (the owner's page), no path. /os redirects
   * the owner here from a phone nudge. Unset = /os answers 503.
   */
  DOVETAILS_OS_PUBLIC_URL: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z
      .string()
      .url()
      .refine((v) => {
        const u = new URL(v);
        return (
          (u.protocol === "https:" || u.protocol === "http:") &&
          (u.pathname === "/" || u.pathname === "") &&
          !u.search &&
          !u.hash &&
          !u.username &&
          !u.password
        );
      }, "DOVETAILS_OS_PUBLIC_URL must be an http(s) origin with no path, e.g. https://os.example.com")
      .transform((v) => new URL(v).origin)
      .optional(),
  ),
});

let cachedEnv: ReturnType<typeof schema.parse> | null = null;

export function getEnv() {
  if (cachedEnv) return cachedEnv;

  // During Next.js build (not runtime), real env vars may not be present.
  // Return safe placeholders so `next build` succeeds in CI without secrets.
  // At runtime the full validation runs and throws if misconfigured.
  if (process.env.NEXT_PHASE === "phase-production-build") {
    cachedEnv = schema.parse({
      DATABASE_URL: "postgres://placeholder",
      AUTH_SECRET: "placeholder-secret-must-be-at-least-32-characters!!",
      NODE_ENV: "production",
    });
    return cachedEnv;
  }

  const result = schema.safeParse(process.env);
  if (!result.success) {
    const messages = result.error.issues
      .map((i) => `  • ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`[startup] Environment configuration error:\n${messages}`);
  }

  cachedEnv = result.data;
  return cachedEnv;
}

/** Reset the cached result. Test use only. */
export function _resetEnvCache(): void {
  cachedEnv = null;
}
