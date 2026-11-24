CREATE TABLE business_card_people (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK(revision > 0),
  data TEXT CHECK(data IS NULL OR json_valid(data))
) STRICT;

CREATE TABLE business_card_proposals (
  id TEXT PRIMARY KEY,
  run_key TEXT NOT NULL UNIQUE,
  operation TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected')),
  changes TEXT NOT NULL CHECK(json_valid(changes)),
  created_at INTEGER NOT NULL,
  decided_at INTEGER
) STRICT;

CREATE TABLE business_card_history (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES business_card_proposals(id),
  person_id TEXT NOT NULL REFERENCES business_card_people(id),
  revision INTEGER NOT NULL CHECK(revision > 0),
  before_data TEXT CHECK(before_data IS NULL OR json_valid(before_data)),
  after_data TEXT CHECK(after_data IS NULL OR json_valid(after_data)),
  UNIQUE(person_id, revision)
) STRICT;

CREATE INDEX business_card_proposals_status ON business_card_proposals(status, created_at);
