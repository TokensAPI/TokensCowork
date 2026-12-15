-- Which TokensAPI models TokensCowork shows (T0142). The model plugin reads the merged answer at
-- GET /v1/model-policy (services/model-policy.js); the console's 模型管理 edits these rows.
--
-- A rule is a pattern -- an exact model name, or a prefix ending in `*` -- and whether matching models
-- are shown. A NULL organization is a global rule; an organization's rule takes the place of the
-- global rule with the same pattern for that organization's Keys. Among the rules a model matches,
-- the exact name wins, then the longest prefix.
CREATE TABLE IF NOT EXISTS model_policy_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER REFERENCES market_organizations(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL CHECK(length(pattern) BETWEEN 1 AND 128),
  visible INTEGER NOT NULL CHECK(visible IN (0,1)),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 200),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS model_policy_rules_scope ON model_policy_rules(ifnull(organization_id, 0), pattern);
-- When each scope's rules last changed (0 = the global rules), so a deletion moves the answer's
-- updatedAt as well as an edit does.
CREATE TABLE IF NOT EXISTS model_policy_scopes (
  organization_id INTEGER PRIMARY KEY CHECK(organization_id >= 0),
  updated_at INTEGER NOT NULL
);
-- The user's decision of 2026-12-15: GPT, Codex and Claude models are hidden everywhere until the
-- console says otherwise.
INSERT OR IGNORE INTO model_policy_rules(organization_id,pattern,visible,note,updated_at,updated_by) VALUES
  (NULL,'claude-*',0,'默认隐藏',CAST(strftime('%s','now') AS INTEGER)*1000,'migration'),
  (NULL,'gpt-*',0,'默认隐藏',CAST(strftime('%s','now') AS INTEGER)*1000,'migration'),
  (NULL,'codex*',0,'默认隐藏',CAST(strftime('%s','now') AS INTEGER)*1000,'migration');
INSERT OR IGNORE INTO model_policy_scopes(organization_id,updated_at) VALUES(0,CAST(strftime('%s','now') AS INTEGER)*1000);
