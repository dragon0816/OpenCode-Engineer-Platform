CREATE TABLE external_helper_limits (
  provider TEXT PRIMARY KEY REFERENCES external_helper_settings(provider),
  timeout_seconds INTEGER NOT NULL CHECK(timeout_seconds BETWEEN 15 AND 1800),
  max_turns INTEGER,
  CHECK((provider = 'claude_code' AND max_turns IS NOT NULL AND max_turns BETWEEN 1 AND 100)
    OR (provider <> 'claude_code' AND max_turns IS NULL))
) STRICT;
