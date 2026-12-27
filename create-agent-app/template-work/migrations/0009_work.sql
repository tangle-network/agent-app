-- Companies and their people. The columns are the ones createTeamTables reads
-- (src/work/companies.ts); `company` is this app's workspace table.
CREATE TABLE organization (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'personal',
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_organization_created_by ON organization (created_by);
CREATE TABLE organization_member (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX uniq_org_member_user ON organization_member (organization_id, user_id);
CREATE INDEX idx_org_member_user ON organization_member (user_id);
CREATE TABLE company (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_company_organization ON company (organization_id);
CREATE TABLE workspace_member (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  workspace_id TEXT NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  organization_member_id TEXT REFERENCES organization_member(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'editor',
  invited_by TEXT,
  invite_email TEXT,
  invite_token TEXT,
  invited_at INTEGER NOT NULL DEFAULT (unixepoch()),
  accepted_at INTEGER
);
CREATE UNIQUE INDEX uniq_workspace_member_org_member ON workspace_member (workspace_id, organization_member_id);
CREATE INDEX idx_workspace_member_user ON workspace_member (workspace_id, user_id);
CREATE INDEX idx_member_user ON workspace_member (user_id);
CREATE UNIQUE INDEX idx_member_invite_token ON workspace_member (invite_token);

-- Files people add. The bytes are in the FILES bucket; every read goes through
-- the company check.
CREATE TABLE company_file (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL
);
CREATE INDEX idx_company_file ON company_file (company_id, added_at);

-- Pieces of work, their approvals and their history: TASKS_D1_SCHEMA_SQL from
-- @tangle-network/agent-app/tasks. tests/work.e2e.test.ts fails if they differ.
CREATE TABLE agent_task (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  owner_id TEXT,
  parent_id TEXT,
  revision INTEGER NOT NULL,
  next_wake_at INTEGER,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  write_id TEXT NOT NULL,
  record TEXT NOT NULL
);
CREATE INDEX agent_task_due ON agent_task (next_wake_at) WHERE next_wake_at IS NOT NULL;
CREATE INDEX agent_task_workspace ON agent_task (workspace_id, updated_at);
CREATE INDEX agent_task_parent ON agent_task (parent_id) WHERE parent_id IS NOT NULL;
CREATE TABLE agent_task_event (
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  position INTEGER NOT NULL,
  workspace_id TEXT NOT NULL,
  idempotency_key TEXT,
  at INTEGER NOT NULL,
  event TEXT NOT NULL,
  PRIMARY KEY (task_id, revision, position)
) WITHOUT ROWID;
CREATE UNIQUE INDEX agent_task_event_key ON agent_task_event (task_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- This app's own record. Replace it, src/work/bill.ts and web/work/Bill.tsx
-- with yours.
CREATE TABLE bill (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  supplier TEXT NOT NULL,
  reference TEXT NOT NULL,
  due_on TEXT NOT NULL,
  currency TEXT NOT NULL,
  lines TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  file_id TEXT REFERENCES company_file(id),
  -- Raised by every saved correction. An approval names the version it was for.
  version INTEGER NOT NULL DEFAULT 1,
  approved_at INTEGER,
  approved_by TEXT
);
CREATE INDEX idx_bill_reference ON bill (company_id, supplier COLLATE NOCASE, reference COLLATE NOCASE);
