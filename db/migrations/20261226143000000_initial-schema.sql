-- Up Migration

CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  github_id bigint NOT NULL UNIQUE,
  username text NOT NULL,
  avatar_url text
);

CREATE TABLE projects (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repo_full_name text NOT NULL UNIQUE,
  installation_id bigint NOT NULL,
  created_by bigint NOT NULL REFERENCES users (id)
);

CREATE TABLE pull_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id bigint NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number > 0),
  title text NOT NULL,
  author text NOT NULL,
  -- Empty until the merge base is known. GitHub does not send it in the event.
  before_sha text,
  after_sha text NOT NULL,
  status text NOT NULL CHECK (
    status IN ('waiting', 'building', 'starting', 'ready', 'failed', 'deleted')
  ),
  is_open boolean NOT NULL DEFAULT true,
  error text,
  before_note text,
  before_url text,
  after_url text,
  github_comment_id bigint,
  last_used_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number)
);

CREATE TABLE jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pull_request_id bigint NOT NULL REFERENCES pull_requests (id) ON DELETE CASCADE,
  type text NOT NULL CHECK (
    type IN ('create', 'update_after', 'reset', 'compare', 'delete')
  ),
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')
  ),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);

-- The database itself refuses a second running job for the same PR, so a
-- mistake in the worker cannot make two jobs change the same copies at once.
CREATE UNIQUE INDEX jobs_one_running_per_pull_request
  ON jobs (pull_request_id)
  WHERE status = 'running';

CREATE INDEX jobs_queued_oldest_first
  ON jobs (created_at)
  WHERE status = 'queued';

CREATE TABLE comparisons (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pull_request_id bigint NOT NULL REFERENCES pull_requests (id) ON DELETE CASCADE,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX comparisons_newest_first
  ON comparisons (pull_request_id, created_at DESC);

CREATE TABLE logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pull_request_id bigint NOT NULL REFERENCES pull_requests (id) ON DELETE CASCADE,
  copy text NOT NULL CHECK (copy IN ('before', 'after')),
  service text NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX logs_by_pull_request ON logs (pull_request_id, created_at);

-- GitHub can send the same event twice. The primary key makes repeats visible.
CREATE TABLE webhook_deliveries (
  delivery_id text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration

DROP TABLE webhook_deliveries;
DROP TABLE logs;
DROP TABLE comparisons;
DROP TABLE jobs;
DROP TABLE pull_requests;
DROP TABLE projects;
DROP TABLE users;
