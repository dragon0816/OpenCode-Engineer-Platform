CREATE TABLE plugin_intakes (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  context TEXT NOT NULL CHECK(json_valid(context)),
  input TEXT NOT NULL CHECK(json_valid(input)),
  bytes BLOB,
  candidates TEXT NOT NULL CHECK(json_valid(candidates)),
  selected TEXT CHECK(selected IS NULL OR json_valid(selected)),
  settings TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(settings)),
  state TEXT NOT NULL CHECK(state IN ('choice','settings','parked','running','succeeded','failed','interrupted')),
  reason TEXT,
  progress INTEGER NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
  created_at INTEGER NOT NULL
) STRICT;
