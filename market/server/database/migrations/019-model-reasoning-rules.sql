-- What TokensCowork sends for each of the four reasoning levels (Off / Low / High / Max) the app shows
-- for every model (agent-hub docs/model-policy-contract.md, 思考规则). The model plugin reads the merged
-- answer's reasoningRules at GET /v1/model-policy (services/model-policy.js); the console's 模型管理
-- edits these rows next to the display rules.
--
-- The pattern, the scopes (a NULL organization is a global rule; an organization's rule takes the
-- place of the global rule with the same pattern for its Keys) and the matching (the exact name wins,
-- then the longest prefix) are those of model_policy_rules. Each level holds the effort actually sent,
-- or NULL for "send no reasoning parameter at this level". A model no rule matches is sent the plugin's
-- default (Off sends none, the others as named). Changes move the same model_policy_scopes time.
CREATE TABLE IF NOT EXISTS model_reasoning_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER REFERENCES market_organizations(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL CHECK(length(pattern) BETWEEN 1 AND 128),
  effort_off TEXT CHECK(effort_off IS NULL OR effort_off IN ('none','minimal','low','medium','high','xhigh','max')),
  effort_low TEXT CHECK(effort_low IS NULL OR effort_low IN ('none','minimal','low','medium','high','xhigh','max')),
  effort_high TEXT CHECK(effort_high IS NULL OR effort_high IN ('none','minimal','low','medium','high','xhigh','max')),
  effort_max TEXT CHECK(effort_max IS NULL OR effort_max IN ('none','minimal','low','medium','high','xhigh','max')),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 200),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS model_reasoning_rules_scope ON model_reasoning_rules(ifnull(organization_id, 0), pattern);
-- The user's decision of 2026-12-22: GLM 5.3 cannot turn reasoning off, so its Off sends low; the
-- other levels as named.
INSERT OR IGNORE INTO model_reasoning_rules(organization_id,pattern,effort_off,effort_low,effort_high,effort_max,note,updated_at,updated_by) VALUES
  (NULL,'glm-5.3*','low','low','high','max','Off 发 low',CAST(strftime('%s','now') AS INTEGER)*1000,'migration');
INSERT INTO model_policy_scopes(organization_id,updated_at) VALUES(0,CAST(strftime('%s','now') AS INTEGER)*1000)
  ON CONFLICT(organization_id) DO UPDATE SET updated_at=excluded.updated_at;
