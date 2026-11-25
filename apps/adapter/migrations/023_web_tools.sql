CREATE TABLE agent_web_settings (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  read_enabled INTEGER NOT NULL CHECK(read_enabled IN (0,1)),
  search_enabled INTEGER NOT NULL CHECK(search_enabled IN (0,1))
) STRICT;

CREATE TABLE gateway_search_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  tool TEXT NOT NULL
) STRICT;

CREATE TABLE web_tool_audit (
  id INTEGER PRIMARY KEY,
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('read','search')),
  target TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
) STRICT;

CREATE TABLE web_confidential_sessions (
  session_id TEXT PRIMARY KEY
) STRICT;
