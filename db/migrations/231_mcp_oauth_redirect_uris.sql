ALTER TABLE mcp_oauth_clients
  DROP CONSTRAINT mcp_oauth_clients_redirect_uris_check,
  ADD CONSTRAINT mcp_oauth_clients_redirect_uris_check
    CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10);
