CREATE TABLE IF NOT EXISTS web_conversation_models (
  session_id TEXT PRIMARY KEY REFERENCES web_sessions(id) ON DELETE CASCADE,
  selection TEXT NOT NULL CHECK(json_valid(selection))
) STRICT;

CREATE TABLE IF NOT EXISTS web_assistant_helper_models (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  selection TEXT NOT NULL CHECK(json_valid(selection))
) STRICT;

CREATE TABLE IF NOT EXISTS web_model_favorites (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  PRIMARY KEY(provider, model)
) STRICT;
