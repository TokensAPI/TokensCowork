-- The reasoning rules' values, narrowed to the DeepSeek document's OpenAI format (2026-12-22, contract
-- section 思考规则修订; https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/): a level is
-- `disabled` (sends thinking: {type: "disabled"}), `low` / `high` / `max` (sends reasoning_effort),
-- or NULL (sends nothing). none, minimal, medium and xhigh are gone. `disabled` turns thinking off,
-- so only Off may hold it; Low / High / Max hold a reasoning_effort or NULL.
--
-- SQLite cannot change a CHECK in place, so the table is rebuilt with the same columns, index and
-- rows. 019 and this migration ship together, so the only row is the seeded glm-5.3* (low / low /
-- high / max), which stays as it is; any value outside its column's set (disabled included, on Low /
-- High / Max) would be carried over as NULL.
CREATE TABLE model_reasoning_rules_next (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER REFERENCES market_organizations(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL CHECK(length(pattern) BETWEEN 1 AND 128),
  effort_off TEXT CHECK(effort_off IS NULL OR effort_off IN ('disabled','low','high','max')),
  effort_low TEXT CHECK(effort_low IS NULL OR effort_low IN ('low','high','max')),
  effort_high TEXT CHECK(effort_high IS NULL OR effort_high IN ('low','high','max')),
  effort_max TEXT CHECK(effort_max IS NULL OR effort_max IN ('low','high','max')),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 200),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);
INSERT INTO model_reasoning_rules_next(id,organization_id,pattern,effort_off,effort_low,effort_high,effort_max,note,updated_at,updated_by)
  SELECT id, organization_id, pattern,
    CASE WHEN effort_off IN ('disabled','low','high','max') THEN effort_off END,
    CASE WHEN effort_low IN ('low','high','max') THEN effort_low END,
    CASE WHEN effort_high IN ('low','high','max') THEN effort_high END,
    CASE WHEN effort_max IN ('low','high','max') THEN effort_max END,
    note, updated_at, updated_by
  FROM model_reasoning_rules;
DROP TABLE model_reasoning_rules;
ALTER TABLE model_reasoning_rules_next RENAME TO model_reasoning_rules;
CREATE UNIQUE INDEX IF NOT EXISTS model_reasoning_rules_scope ON model_reasoning_rules(ifnull(organization_id, 0), pattern);
