-- One atomic set per scope. A missing organization row inherits the platform defaults.
CREATE TABLE IF NOT EXISTS model_preferences (
  organization_id INTEGER REFERENCES market_organizations(id) ON DELETE CASCADE,
  preferences TEXT NOT NULL CHECK(json_valid(preferences)),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS model_preferences_scope ON model_preferences(ifnull(organization_id, 0));
