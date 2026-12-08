-- Plugins (外掛) on Gateway agents, phase 3 of PROPOSAL_APPLICATIONS_AND_PLUGINS (C.2, C.3). Per-agent enabling is stored
-- in agent_capabilities with kind 'plugin' (its CHECK already allows it), so it needs no table here.
-- Plugin Skills projected into the Skill library: one row per Skill of a ready plugin, rebuilt whenever the plugin's
-- installed parts change. Names never repeat an installed_skills name; the agent's own Skill choices are never rewritten.
CREATE TABLE IF NOT EXISTS agent_plugin_skills (
  name TEXT PRIMARY KEY,
  plugin TEXT NOT NULL COLLATE NOCASE REFERENCES agent_plugins(name) ON DELETE CASCADE ON UPDATE RESTRICT,
  skill TEXT NOT NULL,
  description TEXT NOT NULL,
  instructions TEXT NOT NULL,
  files TEXT NOT NULL,
  user_invocable INTEGER NOT NULL CHECK(user_invocable IN (0, 1)),
  UNIQUE(plugin, skill)
) STRICT;
-- Plugin settings (userConfig) that are not sensitive. Sensitive values go to the Windows credential store through
-- the existing MCP credential path and are never written here. Settings survive updates and are removed on uninstall.
CREATE TABLE IF NOT EXISTS agent_plugin_settings (
  plugin TEXT NOT NULL COLLATE NOCASE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY(plugin, key)
) STRICT;
