-- User accounts and provider connections
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  name TEXT,
  provider TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS strava_connections (
  user_id TEXT PRIMARY KEY,
  athlete_id TEXT,
  access_token TEXT,
  refresh_token TEXT,
  expires_at INTEGER,
  scope TEXT,
  connected_at TEXT
);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Existing activity ownership columns are already created by the app migration.
UPDATE activities SET user_id='legacy' WHERE user_id IS NULL;
UPDATE activities SET source='intervals' WHERE source IS NULL;
CREATE INDEX IF NOT EXISTS act_user_d ON activities(user_id,d);

CREATE TABLE IF NOT EXISTS weights_profile (d TEXT,user_id TEXT,kg REAL,at TEXT,PRIMARY KEY(d,user_id));
INSERT OR REPLACE INTO weights_profile (d,user_id,kg,at) SELECT d,'legacy',kg,at FROM weights;
DROP TABLE weights;
ALTER TABLE weights_profile RENAME TO weights;
CREATE INDEX IF NOT EXISTS weight_user_d ON weights(user_id,d);

CREATE TABLE IF NOT EXISTS wellness_profile (d TEXT,user_id TEXT,ctl REAL,atl REAL,rhr INTEGER,hrv REAL,sleep_s INTEGER,weight REAL,PRIMARY KEY(d,user_id));
INSERT OR REPLACE INTO wellness_profile (d,user_id,ctl,atl,rhr,hrv,sleep_s,weight) SELECT d,'legacy',ctl,atl,rhr,hrv,sleep_s,weight FROM wellness;
DROP TABLE wellness;
ALTER TABLE wellness_profile RENAME TO wellness;
CREATE INDEX IF NOT EXISTS wellness_user_d ON wellness(user_id,d);

ALTER TABLE plan ADD COLUMN user_id TEXT;
UPDATE plan SET user_id='legacy' WHERE user_id IS NULL;

CREATE TABLE IF NOT EXISTS plan_profile (id INTEGER PRIMARY KEY AUTOINCREMENT,d TEXT,user_id TEXT,name TEXT,sport TEXT,mins INTEGER,text TEXT,why TEXT,status TEXT,icu_id TEXT,at TEXT);
INSERT OR IGNORE INTO plan_profile (d,user_id,name,sport,mins,text,why,status,icu_id,at) SELECT d,'legacy',name,sport,mins,text,why,status,icu_id,at FROM plan;
DROP TABLE plan;
ALTER TABLE plan_profile RENAME TO plan;
CREATE INDEX IF NOT EXISTS plan_user_d ON plan(user_id,d);

CREATE TABLE IF NOT EXISTS health_metrics (user_id TEXT,d TEXT,type TEXT,value REAL,unit TEXT,source TEXT,at TEXT,PRIMARY KEY(user_id,d,type));
CREATE INDEX IF NOT EXISTS health_metrics_user ON health_metrics(user_id,d,type);
