-- Project computer names (owner request 2026-12-11). The name of the computer each project was opened on, so the
-- Projects list can say which device a project belongs to. OEP writes a row when a project is bound or handed over and
-- seeds one row per existing binding with this computer's name when the table is created (project-computers.ts).
-- No existing row changes, so a rollback to schema 49 finds every row as it was.
CREATE TABLE IF NOT EXISTS assistant_project_computers (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  computer_name TEXT NOT NULL CHECK(length(computer_name) BETWEEN 1 AND 255)
) STRICT;
