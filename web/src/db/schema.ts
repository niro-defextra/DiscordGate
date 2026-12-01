export const SQLITE_MIGRATIONS = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  api_key_id TEXT NOT NULL UNIQUE,
  hmac_secret TEXT NOT NULL,
  return_effects_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  revoked_at TEXT NULL
);

CREATE TABLE IF NOT EXISTS player_links (
  id TEXT PRIMARY KEY,
  minecraft_username TEXT NOT NULL,
  minecraft_username_lower TEXT NOT NULL UNIQUE,
  minecraft_offline_uuid TEXT NOT NULL,
  discord_user_id TEXT NOT NULL UNIQUE,
  discord_username TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'REGISTERED',
  ip_resume_enabled INTEGER NOT NULL DEFAULT 0,
  linked_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NULL
);

CREATE TABLE IF NOT EXISTS registration_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  server_id TEXT NOT NULL REFERENCES servers(id),
  connection_session_id TEXT NOT NULL,
  minecraft_username TEXT NOT NULL,
  minecraft_username_lower TEXT NOT NULL,
  minecraft_offline_uuid TEXT NOT NULL,
  player_ip_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  redeemed_at TEXT NULL,
  redeemed_by_discord_id TEXT NULL,
  invalidated_at TEXT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reg_codes_session
  ON registration_codes (server_id, connection_session_id);

CREATE INDEX IF NOT EXISTS idx_reg_codes_username
  ON registration_codes (server_id, minecraft_username_lower);

CREATE TABLE IF NOT EXISTS login_requests (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(id),
  connection_session_id TEXT NOT NULL UNIQUE,
  minecraft_username TEXT NOT NULL,
  minecraft_username_lower TEXT NOT NULL,
  minecraft_offline_uuid TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  player_ip_hash TEXT NOT NULL,
  match_code_hash TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  approval_nonce TEXT NULL,
  approval_signature TEXT NULL,
  approved_at TEXT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_requests_user_status
  ON login_requests (minecraft_username_lower, status);

CREATE INDEX IF NOT EXISTS idx_login_requests_discord_status
  ON login_requests (discord_user_id, status);

CREATE TABLE IF NOT EXISTS ip_resume_grants (
  minecraft_username_lower TEXT NOT NULL,
  server_id TEXT NOT NULL REFERENCES servers(id),
  ip_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  invalidated_at TEXT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (minecraft_username_lower, server_id)
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  return_to TEXT NOT NULL DEFAULT '/verify',
  expires_at TEXT NOT NULL,
  consumed_at TEXT NULL
);

CREATE TABLE IF NOT EXISTS web_sessions (
  id TEXT PRIMARY KEY,
  discord_user_id TEXT NOT NULL,
  discord_username TEXT NOT NULL,
  csrf_token TEXT NOT NULL DEFAULT '',
  last_reauth_at TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS used_nonces (
  server_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (server_id, nonce)
);

CREATE TABLE IF NOT EXISTS server_heartbeats (
  server_id TEXT PRIMARY KEY REFERENCES servers(id),
  online_players_json TEXT NOT NULL,
  online_count INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_requests (
  id TEXT PRIMARY KEY,
  minecraft_username TEXT NOT NULL,
  minecraft_username_lower TEXT NOT NULL,
  old_discord_user_id TEXT NOT NULL,
  new_discord_user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  lock_old_account INTEGER NOT NULL DEFAULT 1,
  created_by_admin_id TEXT NOT NULL,
  second_approver_admin_id TEXT NULL,
  status TEXT NOT NULL,
  cooldown_hours INTEGER NOT NULL,
  execute_after TEXT NULL,
  completed_at TEXT NULL,
  cancelled_at TEXT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recovery_old_discord
  ON recovery_requests (old_discord_user_id, status);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by_admin_id TEXT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  server_id TEXT NULL,
  minecraft_username_lower TEXT NULL,
  discord_user_id TEXT NULL,
  ip_address TEXT NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

export const POSTGRES_MIGRATIONS = `
CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  api_key_id TEXT NOT NULL UNIQUE,
  hmac_secret TEXT NOT NULL,
  return_effects_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT NULL
);

ALTER TABLE servers ADD COLUMN IF NOT EXISTS return_effects_enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS player_links (
  id TEXT PRIMARY KEY,
  minecraft_username TEXT NOT NULL,
  minecraft_username_lower TEXT NOT NULL UNIQUE,
  minecraft_offline_uuid TEXT NOT NULL,
  discord_user_id TEXT NOT NULL UNIQUE,
  discord_username TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'REGISTERED',
  ip_resume_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  linked_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NULL
);

ALTER TABLE player_links ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'REGISTERED';
ALTER TABLE player_links ADD COLUMN IF NOT EXISTS ip_resume_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE player_links ADD COLUMN IF NOT EXISTS updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE player_links ADD COLUMN IF NOT EXISTS last_seen_at TEXT NULL;

CREATE TABLE IF NOT EXISTS registration_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  server_id TEXT NOT NULL REFERENCES servers(id),
  connection_session_id TEXT NOT NULL,
  minecraft_username TEXT NOT NULL,
  minecraft_username_lower TEXT NOT NULL,
  minecraft_offline_uuid TEXT NOT NULL,
  player_ip_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  redeemed_at TEXT NULL,
  redeemed_by_discord_id TEXT NULL,
  invalidated_at TEXT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reg_codes_session
  ON registration_codes (server_id, connection_session_id);

CREATE INDEX IF NOT EXISTS idx_reg_codes_username
  ON registration_codes (server_id, minecraft_username_lower);

CREATE TABLE IF NOT EXISTS login_requests (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(id),
  connection_session_id TEXT NOT NULL UNIQUE,
  minecraft_username TEXT NOT NULL,
  minecraft_username_lower TEXT NOT NULL,
  minecraft_offline_uuid TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  player_ip_hash TEXT NOT NULL,
  match_code_hash TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  approval_nonce TEXT NULL,
  approval_signature TEXT NULL,
  approved_at TEXT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_requests_user_status
  ON login_requests (minecraft_username_lower, status);

CREATE INDEX IF NOT EXISTS idx_login_requests_discord_status
  ON login_requests (discord_user_id, status);

CREATE TABLE IF NOT EXISTS ip_resume_grants (
  minecraft_username_lower TEXT NOT NULL,
  server_id TEXT NOT NULL REFERENCES servers(id),
  ip_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  invalidated_at TEXT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (minecraft_username_lower, server_id)
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  return_to TEXT NOT NULL DEFAULT '/verify',
  expires_at TEXT NOT NULL,
  consumed_at TEXT NULL
);

ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS return_to TEXT NOT NULL DEFAULT '/verify';

CREATE TABLE IF NOT EXISTS web_sessions (
  id TEXT PRIMARY KEY,
  discord_user_id TEXT NOT NULL,
  discord_username TEXT NOT NULL,
  csrf_token TEXT NOT NULL DEFAULT '',
  last_reauth_at TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

ALTER TABLE web_sessions ADD COLUMN IF NOT EXISTS csrf_token TEXT NOT NULL DEFAULT '';
ALTER TABLE web_sessions ADD COLUMN IF NOT EXISTS last_reauth_at TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS used_nonces (
  server_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (server_id, nonce)
);

CREATE TABLE IF NOT EXISTS server_heartbeats (
  server_id TEXT PRIMARY KEY REFERENCES servers(id),
  online_players_json TEXT NOT NULL,
  online_count INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_requests (
  id TEXT PRIMARY KEY,
  minecraft_username TEXT NOT NULL,
  minecraft_username_lower TEXT NOT NULL,
  old_discord_user_id TEXT NOT NULL,
  new_discord_user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  lock_old_account INTEGER NOT NULL DEFAULT 1,
  created_by_admin_id TEXT NOT NULL,
  second_approver_admin_id TEXT NULL,
  status TEXT NOT NULL,
  cooldown_hours INTEGER NOT NULL,
  execute_after TEXT NULL,
  completed_at TEXT NULL,
  cancelled_at TEXT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recovery_old_discord
  ON recovery_requests (old_discord_user_id, status);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by_admin_id TEXT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  server_id TEXT NULL,
  minecraft_username_lower TEXT NULL,
  discord_user_id TEXT NULL,
  ip_address TEXT NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;
