-- The TokensAPI Key the console's 模型管理 reads the model list with (T0142 follow-up), set from the
-- console because the server's .env cannot always be edited. One row at most. The value is sealed
-- with MARKET_KEY_ENCRYPTION_SECRET (security/key-vault.js, as the Key directory does) and never
-- returned; the console sees only the hint (sk-…abcd). MARKET_MODELS_API_KEY in .env, when set,
-- takes precedence over this row.
CREATE TABLE IF NOT EXISTS model_policy_key (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  encrypted_value TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK(length(fingerprint) = 64),
  hint TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);
