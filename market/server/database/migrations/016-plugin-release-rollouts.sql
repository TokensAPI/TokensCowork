-- Staged rollout of plugin versions (T0118), by the same rules as the desktop app's rollout (013 / 014):
-- user hold -> user early -> organization hold -> organization early -> the percentage. The market
-- answers each caller with the newest version it may have, in the catalog's latestVersion and in the
-- private Registry packument's dist-tags.latest (services/plugin-releases.js).
--
-- Tables of their own rather than a "target" column on the app's tables: those tables are keyed by
-- version alone, and changing a key in SQLite means rebuilding a live table. These have the same
-- columns plus the plugin.

-- The per-plugin switch. A row means the plugin's rollout is on; no row (the default) means every
-- published version reaches everyone at once, exactly as before. `baseline` is the version the
-- plugin's Registry named latest when the switch was turned on: it and every version below it count
-- as full, so turning the switch on changes nothing for anyone. Turning it off removes the row.
CREATE TABLE IF NOT EXISTS plugin_rollout_settings (
  plugin_id TEXT PRIMARY KEY REFERENCES market_plugins(id) ON DELETE CASCADE,
  baseline TEXT NOT NULL CHECK(length(baseline) BETWEEN 5 AND 64),
  enabled_at INTEGER NOT NULL
);
-- One row per plugin version above the baseline that the administrator has set up. A version above
-- the baseline without a row is a draft: nobody is offered it. draft / rolling / paused / full mean
-- what they mean for the app (percent is 100 when full).
CREATE TABLE IF NOT EXISTS plugin_release_rollouts (
  plugin_id TEXT NOT NULL REFERENCES market_plugins(id) ON DELETE CASCADE,
  version TEXT NOT NULL CHECK(length(version) BETWEEN 5 AND 20),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','rolling','paused','full')),
  percent INTEGER NOT NULL DEFAULT 0 CHECK(percent BETWEEN 0 AND 100),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(plugin_id, version)
);
-- The organizations a plugin version goes to first (early) or is held back from (hold); one
-- organization is on at most one of the two lists of a version.
CREATE TABLE IF NOT EXISTS plugin_release_rollout_orgs (
  plugin_id TEXT NOT NULL,
  version TEXT NOT NULL,
  organization_id INTEGER NOT NULL REFERENCES market_organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('early','hold')),
  PRIMARY KEY(plugin_id, version, organization_id),
  FOREIGN KEY(plugin_id, version) REFERENCES plugin_release_rollouts(plugin_id, version) ON DELETE CASCADE
);
-- The users (TokensAPI user ids) a plugin version goes to first or is held back from; a user's
-- setting comes before their organization's. No foreign key to market_users, as for the app.
CREATE TABLE IF NOT EXISTS plugin_release_rollout_users (
  plugin_id TEXT NOT NULL,
  version TEXT NOT NULL,
  user_id INTEGER NOT NULL CHECK(user_id > 0),
  kind TEXT NOT NULL CHECK(kind IN ('early','hold')),
  PRIMARY KEY(plugin_id, version, user_id),
  FOREIGN KEY(plugin_id, version) REFERENCES plugin_release_rollouts(plugin_id, version) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS plugin_release_rollout_users_user ON plugin_release_rollout_users(user_id);
-- The version each TokensAPI account was last told is its newest, per plugin with the switch on (the
-- console's 已提供). Only callers whose Key resolves to an account are recorded; the app does not
-- report which plugin versions are installed, so there is no "upgraded" count. Rows not seen for 90
-- days are removed by the server's hourly job.
CREATE TABLE IF NOT EXISTS plugin_release_offers (
  plugin_id TEXT NOT NULL REFERENCES market_plugins(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL CHECK(account_id > 0),
  version TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY(plugin_id, account_id)
);
CREATE INDEX IF NOT EXISTS plugin_release_offers_seen ON plugin_release_offers(last_seen_at);
