-- Up Migration

-- The value of updated_at that the PR comment on GitHub shows. When the two
-- differ, the comment is out of date and the worker edits it. This way the API
-- never has to call GitHub, and a comment that failed is simply tried again.
ALTER TABLE pull_requests ADD COLUMN commented_at timestamptz;

-- Down Migration

ALTER TABLE pull_requests DROP COLUMN commented_at;
