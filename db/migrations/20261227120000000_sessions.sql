-- Up Migration

-- One row for each browser that is signed in. The browser keeps a random token in
-- a cookie. Only its SHA-256 hash is stored here, so nobody who reads this table
-- can sign in with it. There is no GitHub token, because Spawnr keeps none.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

-- Down Migration

DROP TABLE sessions;
