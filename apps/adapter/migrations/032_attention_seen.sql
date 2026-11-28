-- Owner attention: badges, the top bar list of new items and desktop notifications.
-- Additive only. Items stay in their own tables; these rows keep markers and preferences.

-- When the owner last opened a page or item group, such as 'review' or 'plugin:<id>'.
-- Items that appeared after seen_at count as new for that scope.
CREATE TABLE IF NOT EXISTS attention_seen (
  owner TEXT NOT NULL CHECK(length(owner) BETWEEN 1 AND 64),
  scope TEXT NOT NULL CHECK(length(scope) BETWEEN 1 AND 160),
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (owner, scope)
) STRICT;

-- When OEP first noticed an item that has no time of its own, such as a review draft or a
-- plugin event that failed later. Rows for items that no longer need attention are removed.
CREATE TABLE IF NOT EXISTS attention_observed (
  item TEXT PRIMARY KEY CHECK(length(item) BETWEEN 1 AND 240),
  observed_at INTEGER NOT NULL
) STRICT;

-- Badge and desktop notification switches, and the newest item a desktop notification covered.
CREATE TABLE IF NOT EXISTS attention_preferences (
  owner TEXT PRIMARY KEY CHECK(length(owner) BETWEEN 1 AND 64),
  badges INTEGER NOT NULL DEFAULT 1 CHECK(badges IN (0, 1)),
  desktop INTEGER NOT NULL DEFAULT 1 CHECK(desktop IN (0, 1)),
  notified_at INTEGER
) STRICT;
