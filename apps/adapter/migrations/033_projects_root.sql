CREATE TABLE web_project_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  projects_root TEXT NOT NULL
) STRICT;
