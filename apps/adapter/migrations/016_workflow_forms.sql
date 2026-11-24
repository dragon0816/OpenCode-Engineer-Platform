CREATE TABLE workflow_settings (
  workflow_key TEXT PRIMARY KEY,
  values_json TEXT NOT NULL CHECK (json_valid(values_json))
) STRICT;

CREATE TABLE workflow_inputs (
  run_id TEXT PRIMARY KEY REFERENCES workflow_runs(id),
  prompt_id TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL,
  continuation TEXT NOT NULL CHECK (json_valid(continuation))
) STRICT;

CREATE TABLE workflow_channel_forms (
  binding_key TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (json_valid(state))
) STRICT;
