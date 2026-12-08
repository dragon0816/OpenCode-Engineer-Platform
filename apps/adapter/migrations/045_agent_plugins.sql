-- Claude Code-style plugins (外掛), installed once and enabled per agent in a later phase
-- (PROPOSAL_APPLICATIONS_AND_PLUGINS B.3, C.2). These are not the Application tables, whose legacy names start with plugin_.
-- The current and previous stored copies are described here; the files live under <data>/agent-plugins/<name>/<folder>/.
CREATE TABLE IF NOT EXISTS agent_plugins (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  version TEXT NOT NULL,
  folder TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest) = 64),
  files TEXT NOT NULL,
  source TEXT NOT NULL,
  details TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('ready', 'integrity-failed')),
  previous TEXT,
  latest TEXT,
  installed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
-- What OEP read from the current copy. derived_id names the OEP object made from a component once phase 3 creates it.
CREATE TABLE IF NOT EXISTS agent_plugin_components (
  plugin TEXT NOT NULL COLLATE NOCASE REFERENCES agent_plugins(name) ON DELETE CASCADE ON UPDATE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('skill', 'command', 'agent', 'mcp', 'hook', 'lsp', 'output-style', 'workflow', 'monitor',
    'theme', 'bin', 'setting')),
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('available', 'claude-code-only', 'unsupported', 'missing-program')),
  derived_id TEXT,
  details TEXT NOT NULL,
  PRIMARY KEY(plugin, kind, name)
) STRICT;
