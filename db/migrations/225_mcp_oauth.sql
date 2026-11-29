-- Migration 225: OAuth 2.1 sign-in for MCP connector apps (TASK-261).
-- Claude and ChatGPT register themselves (RFC 7591), the owner approves them on
-- a consent page, and they call /api/mcp with short-lived access tokens.
--   mcp_oauth_clients  registered apps. account_id is NULL until the owner
--                      approves the app; the first approval claims it.
--   mcp_oauth_codes    one-time authorization codes (PKCE S256, <= 10 min).
--   mcp_oauth_tokens   access (1h) and refresh (30d, rotating) tokens.
-- Codes and tokens are stored only as SHA-256 hex; raw values never reach the DB.
--
-- RLS: every table is account-scoped like the rest of ai-fsm. The register,
-- token and revoke endpoints have no account session by nature, so they go
-- through the SECURITY DEFINER functions below (pattern: migration 178). Each
-- function does one bound job and needs a secret (code/token hash) or the
-- caller's own session context; none lists or edits arbitrary rows.
-- scripts/db-provision-runtime.sh grants EXECUTE only to ai_fsm_web.
-- Additive.

CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  id                          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                  UUID        REFERENCES accounts(id) ON DELETE CASCADE,
  name                        TEXT        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  slug                        TEXT        NOT NULL CHECK (slug ~ '^[a-z0-9-]{1,32}$'),
  redirect_uris               TEXT[]      NOT NULL
                              CHECK (cardinality(redirect_uris) BETWEEN 1 AND 5),
  token_endpoint_auth_method  TEXT        NOT NULL DEFAULT 'none'
                              CHECK (token_endpoint_auth_method IN ('none', 'client_secret_post', 'client_secret_basic')),
  client_secret_hash          TEXT        CHECK (client_secret_hash IS NULL OR client_secret_hash ~ '^[0-9a-f]{64}$'),
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at                 TIMESTAMPTZ,
  last_used_at                TIMESTAMPTZ,
  revoked_at                  TIMESTAMPTZ,
  CHECK ((token_endpoint_auth_method = 'none') = (client_secret_hash IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_mcp_oauth_clients_account
  ON mcp_oauth_clients (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_clients_unclaimed
  ON mcp_oauth_clients (created_at) WHERE account_id IS NULL;

CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash       TEXT        PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  account_id      UUID        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_id       UUID        NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  user_id         UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id       UUID        NOT NULL DEFAULT gen_random_uuid(),
  redirect_uri    TEXT        NOT NULL,
  code_challenge  TEXT        NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  resource        TEXT        NOT NULL,
  scope           TEXT        NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mcp_oauth_codes_client ON mcp_oauth_codes (client_id);

CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  token_hash   TEXT        PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  account_id   UUID        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_id    UUID        NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  user_id      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Every token minted from one authorization code shares a family, so reuse
  -- of a code or a rotated refresh token can revoke the whole chain.
  family_id    UUID        NOT NULL,
  kind         TEXT        NOT NULL CHECK (kind IN ('access', 'refresh')),
  scope        TEXT        NOT NULL,
  expires_at   TIMESTAMPTZ NOT NULL,
  -- Refresh tokens only: set when rotated. A second use revokes the family.
  used_at      TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_family ON mcp_oauth_tokens (family_id);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_client ON mcp_oauth_tokens (client_id);

ALTER TABLE mcp_oauth_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_oauth_clients FORCE ROW LEVEL SECURITY;
ALTER TABLE mcp_oauth_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_oauth_codes FORCE ROW LEVEL SECURITY;
ALTER TABLE mcp_oauth_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_oauth_tokens FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'mcp_oauth_clients' AND policyname = 'mcp_oauth_clients_account') THEN
    CREATE POLICY mcp_oauth_clients_account ON mcp_oauth_clients
      USING (account_id = app_account_id())
      WITH CHECK (account_id = app_account_id());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'mcp_oauth_codes' AND policyname = 'mcp_oauth_codes_account') THEN
    CREATE POLICY mcp_oauth_codes_account ON mcp_oauth_codes
      USING (account_id = app_account_id())
      WITH CHECK (account_id = app_account_id());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'mcp_oauth_tokens' AND policyname = 'mcp_oauth_tokens_account') THEN
    CREATE POLICY mcp_oauth_tokens_account ON mcp_oauth_tokens
      USING (account_id = app_account_id())
      WITH CHECK (account_id = app_account_id());
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Registration (unauthenticated, RFC 7591). Unapproved registrations expire
-- after 30 minutes, and at most 50 may wait at once: when full, the oldest
-- waiting one is evicted, so a flood can never lock out a real registration.
-- An advisory lock serialises the purge/count/evict/insert.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION mcp_oauth_register_client(
  p_name text, p_slug text, p_redirect_uris text[], p_auth_method text, p_secret_hash text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('mcp_oauth_register_client'));
  DELETE FROM public.mcp_oauth_clients
  WHERE account_id IS NULL AND created_at < now() - interval '30 minutes';
  -- Keep the newest 49 waiting registrations, so this one makes at most 50.
  DELETE FROM public.mcp_oauth_clients
  WHERE account_id IS NULL AND id IN (
    SELECT c.id FROM public.mcp_oauth_clients c
    WHERE c.account_id IS NULL
    ORDER BY c.created_at DESC, c.id DESC
    OFFSET 49
  );
  INSERT INTO public.mcp_oauth_clients
    (name, slug, redirect_uris, token_endpoint_auth_method, client_secret_hash)
  VALUES (p_name, p_slug, p_redirect_uris, p_auth_method, p_secret_hash)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION mcp_oauth_register_client(text, text, text[], text, text) FROM PUBLIC;

-- Client lookup by id, for authorize (the app may not be claimed yet) and for
-- client authentication at the token/revoke endpoints.
CREATE OR REPLACE FUNCTION mcp_oauth_client(p_client_id uuid)
RETURNS TABLE (
  id uuid, account_id uuid, name text, slug text, redirect_uris text[],
  token_endpoint_auth_method text, client_secret_hash text, revoked boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT c.id, c.account_id, c.name, c.slug, c.redirect_uris,
         c.token_endpoint_auth_method, c.client_secret_hash, c.revoked_at IS NOT NULL
  FROM public.mcp_oauth_clients c
  WHERE c.id = p_client_id;
$$;
REVOKE ALL ON FUNCTION mcp_oauth_client(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Consent approval. Runs inside the approving user's session (withDbSession):
-- the account and user come from app.current_*, and the user must still be
-- the owner in the users table. Claims an unclaimed app for the account.
-- Returns false when the app is revoked or belongs to another account, or
-- when a non-loopback redirect URI is not one the app registered (loopback
-- URIs may change port, OAuth 2.1 8.4.2, and are matched by the app).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION mcp_oauth_issue_code(
  p_client_id uuid, p_code_hash text, p_redirect_uri text, p_code_challenge text,
  p_resource text, p_scope text, p_ttl_seconds int
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_account uuid := app_account_id();
  v_user uuid := app_user_id();
  v_client public.mcp_oauth_clients;
BEGIN
  IF v_account IS NULL OR v_user IS NULL OR p_ttl_seconds NOT BETWEEN 1 AND 600 THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = v_user AND u.account_id = v_account AND u.role = 'owner'
  ) THEN
    RETURN false;
  END IF;
  SELECT * INTO v_client FROM public.mcp_oauth_clients c WHERE c.id = p_client_id FOR UPDATE;
  IF NOT FOUND OR v_client.revoked_at IS NOT NULL
     OR (v_client.account_id IS NOT NULL AND v_client.account_id <> v_account) THEN
    RETURN false;
  END IF;
  IF NOT (p_redirect_uri = ANY (v_client.redirect_uris))
     AND p_redirect_uri !~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?([/?]|$)' THEN
    RETURN false;
  END IF;
  UPDATE public.mcp_oauth_clients
  SET account_id = v_account, approved_at = COALESCE(approved_at, now())
  WHERE id = p_client_id;
  INSERT INTO public.mcp_oauth_codes
    (code_hash, account_id, client_id, user_id, redirect_uri, code_challenge, resource, scope, expires_at)
  VALUES
    (p_code_hash, v_account, p_client_id, v_user, p_redirect_uri, p_code_challenge, p_resource, p_scope,
     now() + make_interval(secs => p_ttl_seconds));
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION mcp_oauth_issue_code(uuid, text, text, text, text, text, int) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Token endpoint: authorization_code grant. Burns the code on every attempt.
-- A second use of a code revokes every token minted from it (OAuth 2.1 4.1.3).
-- p_verifier_challenge is BASE64URL(SHA256(code_verifier)), computed by the
-- app so the verifier itself never reaches the DB.
-- Returns the granted scope, or NULL for invalid_grant.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION mcp_oauth_exchange_code(
  p_code_hash text, p_client_id uuid, p_redirect_uri text, p_verifier_challenge text,
  p_access_hash text, p_access_ttl_seconds int, p_refresh_hash text, p_refresh_ttl_seconds int
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_code public.mcp_oauth_codes;
BEGIN
  IF p_access_ttl_seconds NOT BETWEEN 1 AND 3600 OR p_refresh_ttl_seconds NOT BETWEEN 1 AND 2592000 THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_code FROM public.mcp_oauth_codes WHERE code_hash = p_code_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_code.used_at IS NOT NULL THEN
    UPDATE public.mcp_oauth_tokens SET revoked_at = now()
    WHERE family_id = v_code.family_id AND revoked_at IS NULL;
    RETURN NULL;
  END IF;
  UPDATE public.mcp_oauth_codes SET used_at = now() WHERE code_hash = p_code_hash;

  IF v_code.expires_at <= now()
     OR v_code.client_id <> p_client_id
     OR v_code.redirect_uri <> p_redirect_uri
     OR v_code.code_challenge <> p_verifier_challenge THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.mcp_oauth_clients c
    WHERE c.id = v_code.client_id AND c.account_id = v_code.account_id AND c.revoked_at IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = v_code.user_id AND u.account_id = v_code.account_id AND u.role = 'owner'
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.mcp_oauth_tokens
    (token_hash, account_id, client_id, user_id, family_id, kind, scope, expires_at)
  VALUES
    (p_access_hash, v_code.account_id, v_code.client_id, v_code.user_id, v_code.family_id,
     'access', v_code.scope, now() + make_interval(secs => p_access_ttl_seconds)),
    (p_refresh_hash, v_code.account_id, v_code.client_id, v_code.user_id, v_code.family_id,
     'refresh', v_code.scope, now() + make_interval(secs => p_refresh_ttl_seconds));
  RETURN v_code.scope;
END;
$$;
REVOKE ALL ON FUNCTION mcp_oauth_exchange_code(text, uuid, text, text, text, int, text, int) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Token endpoint: refresh_token grant with rotation. The presented refresh
-- token is marked used and a new pair is issued in the same family. Presenting
-- an already-rotated refresh token revokes the whole family (OAuth 2.1 4.3.1).
-- Returns the scope, or NULL for invalid_grant.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION mcp_oauth_refresh(
  p_refresh_hash text, p_client_id uuid,
  p_access_hash text, p_access_ttl_seconds int, p_new_refresh_hash text, p_refresh_ttl_seconds int
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tok public.mcp_oauth_tokens;
BEGIN
  IF p_access_ttl_seconds NOT BETWEEN 1 AND 3600 OR p_refresh_ttl_seconds NOT BETWEEN 1 AND 2592000 THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_tok FROM public.mcp_oauth_tokens
  WHERE token_hash = p_refresh_hash AND kind = 'refresh' FOR UPDATE;
  IF NOT FOUND OR v_tok.client_id <> p_client_id OR v_tok.revoked_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF v_tok.used_at IS NOT NULL THEN
    UPDATE public.mcp_oauth_tokens SET revoked_at = now()
    WHERE family_id = v_tok.family_id AND revoked_at IS NULL;
    RETURN NULL;
  END IF;
  IF v_tok.expires_at <= now() THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.mcp_oauth_clients c
    WHERE c.id = v_tok.client_id AND c.account_id = v_tok.account_id AND c.revoked_at IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = v_tok.user_id AND u.account_id = v_tok.account_id AND u.role = 'owner'
  ) THEN
    RETURN NULL;
  END IF;

  UPDATE public.mcp_oauth_tokens SET used_at = now() WHERE token_hash = p_refresh_hash;
  INSERT INTO public.mcp_oauth_tokens
    (token_hash, account_id, client_id, user_id, family_id, kind, scope, expires_at)
  VALUES
    (p_access_hash, v_tok.account_id, v_tok.client_id, v_tok.user_id, v_tok.family_id,
     'access', v_tok.scope, now() + make_interval(secs => p_access_ttl_seconds)),
    (p_new_refresh_hash, v_tok.account_id, v_tok.client_id, v_tok.user_id, v_tok.family_id,
     'refresh', v_tok.scope, now() + make_interval(secs => p_refresh_ttl_seconds));
  RETURN v_tok.scope;
END;
$$;
REVOKE ALL ON FUNCTION mcp_oauth_refresh(text, uuid, text, int, text, int) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- /api/mcp: resolve an access token to its user. Fails for expired or revoked
-- tokens, revoked apps, and users who are no longer the owner. Records the
-- app's last use (at most once a minute).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION mcp_oauth_verify_access(p_access_hash text)
RETURNS TABLE (user_id uuid, account_id uuid, role text, client_slug text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_client uuid;
BEGIN
  SELECT t.client_id, t.user_id, t.account_id, u.role, c.slug
  INTO v_client, user_id, account_id, role, client_slug
  FROM public.mcp_oauth_tokens t
  JOIN public.mcp_oauth_clients c ON c.id = t.client_id AND c.account_id = t.account_id
  JOIN public.users u ON u.id = t.user_id AND u.account_id = t.account_id AND u.role = 'owner'
  WHERE t.token_hash = p_access_hash
    AND t.kind = 'access'
    AND t.revoked_at IS NULL
    AND t.expires_at > now()
    AND c.revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE public.mcp_oauth_clients SET last_used_at = now()
  WHERE id = v_client AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute');
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION mcp_oauth_verify_access(text) FROM PUBLIC;

-- RFC 7009 revocation by the app itself: revokes the token's whole family,
-- only when the token belongs to the authenticated client.
CREATE OR REPLACE FUNCTION mcp_oauth_revoke_token(p_token_hash text, p_client_id uuid)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.mcp_oauth_tokens SET revoked_at = now()
  WHERE revoked_at IS NULL AND family_id IN (
    SELECT t.family_id FROM public.mcp_oauth_tokens t
    WHERE t.token_hash = p_token_hash AND t.client_id = p_client_id
  );
$$;
REVOKE ALL ON FUNCTION mcp_oauth_revoke_token(text, uuid) FROM PUBLIC;

-- Rollback:
-- DROP FUNCTION IF EXISTS mcp_oauth_revoke_token(text, uuid);
-- DROP FUNCTION IF EXISTS mcp_oauth_verify_access(text);
-- DROP FUNCTION IF EXISTS mcp_oauth_refresh(text, uuid, text, int, text, int);
-- DROP FUNCTION IF EXISTS mcp_oauth_exchange_code(text, uuid, text, text, text, int, text, int);
-- DROP FUNCTION IF EXISTS mcp_oauth_issue_code(uuid, text, text, text, text, text, int);
-- DROP FUNCTION IF EXISTS mcp_oauth_client(uuid);
-- DROP FUNCTION IF EXISTS mcp_oauth_register_client(text, text, text[], text, text);
-- DROP TABLE IF EXISTS mcp_oauth_tokens;
-- DROP TABLE IF EXISTS mcp_oauth_codes;
-- DROP TABLE IF EXISTS mcp_oauth_clients;
