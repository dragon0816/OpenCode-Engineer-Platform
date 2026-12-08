-- Plugins (外掛) on Gateway agents, phase 3 review follow-up. A random part per install: the credential names of a
-- plugin's sensitive settings and server values (OEP_MCP_<id>_*) are derived from it, so a later plugin with the same
-- name never inherits an earlier install's secrets. Updates and rollbacks keep it. Rows installed before this column
-- keep NULL and the names they already use until they are uninstalled.
ALTER TABLE agent_plugins ADD COLUMN install_key TEXT;
