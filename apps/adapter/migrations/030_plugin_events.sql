CREATE TABLE plugin_mailbox_settings (
  plugin_id TEXT PRIMARY KEY REFERENCES plugin_installations(plugin_id) ON DELETE CASCADE,
  capacity INTEGER NOT NULL DEFAULT 20 CHECK (capacity BETWEEN 1 AND 100),
  events_per_minute INTEGER NOT NULL DEFAULT 10 CHECK (events_per_minute BETWEEN 1 AND 60),
  dispatches_per_day INTEGER NOT NULL DEFAULT 20 CHECK (dispatches_per_day BETWEEN 0 AND 100),
  skipped INTEGER NOT NULL DEFAULT 0,
  dispatch_day INTEGER NOT NULL DEFAULT 0,
  dispatch_count INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE plugin_events (
  sequence INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  plugin_id TEXT NOT NULL REFERENCES plugin_installations(plugin_id) ON DELETE CASCADE,
  declaration TEXT NOT NULL,
  importance TEXT NOT NULL CHECK (importance IN ('normal','important')),
  payload TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','running','handled','failed','dismissed')),
  ready INTEGER NOT NULL CHECK (ready IN (0,1)),
  reason TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX plugin_events_mailbox ON plugin_events(plugin_id,sequence DESC);
CREATE INDEX plugin_events_ready ON plugin_events(sequence) WHERE state='pending' AND ready=1;

CREATE TABLE plugin_event_admissions (
  plugin_id TEXT NOT NULL REFERENCES plugin_installations(plugin_id) ON DELETE CASCADE,
  admitted_at INTEGER NOT NULL
) STRICT;
CREATE INDEX plugin_event_admission_time ON plugin_event_admissions(admitted_at);
CREATE INDEX plugin_event_admission_plugin ON plugin_event_admissions(plugin_id);
