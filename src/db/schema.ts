import type { SqliteDatabase } from "./database.js";

export function applySchema(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS guild_settings (
      guild_id TEXT PRIMARY KEY,
      app_name TEXT NOT NULL,
      bot_display_name TEXT NOT NULL,
      currency_name TEXT NOT NULL,
      log_channel_id TEXT,
      admin_role_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wallets (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
      is_frozen INTEGER NOT NULL DEFAULT 0,
      freeze_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS bank_accounts (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
      is_frozen INTEGER NOT NULL DEFAULT 0,
      freeze_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      type TEXT NOT NULL,
      from_user_id TEXT,
      to_user_id TEXT,
      wallet_delta INTEGER NOT NULL DEFAULT 0,
      bank_delta INTEGER NOT NULL DEFAULT 0,
      amount INTEGER NOT NULL CHECK (amount >= 0),
      currency_name_snapshot TEXT NOT NULL,
      reason TEXT,
      actor_user_id TEXT NOT NULL,
      source TEXT NOT NULL,
      related_entity_type TEXT,
      related_entity_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_transactions_guild_user_created
      ON transactions (guild_id, from_user_id, to_user_id, created_at);

    CREATE TABLE IF NOT EXISTS account_freezes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      target TEXT NOT NULL,
      reason TEXT NOT NULL,
      frozen_by TEXT NOT NULL,
      unfrozen_by TEXT,
      frozen_at TEXT NOT NULL,
      unfrozen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS voice_reward_settings (
      guild_id TEXT PRIMARY KEY,
      interval_minutes INTEGER NOT NULL DEFAULT 30,
      reward_amount INTEGER NOT NULL DEFAULT 150,
      cap_amount INTEGER NOT NULL DEFAULT 600,
      cap_window TEXT NOT NULL DEFAULT 'daily',
      eligible_channel_ids_json TEXT NOT NULL DEFAULT '[]',
      excluded_channel_ids_json TEXT NOT NULL DEFAULT '[]',
      eligible_role_ids_json TEXT NOT NULL DEFAULT '[]',
      excluded_role_ids_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS voice_reward_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      voice_channel_id TEXT NOT NULL,
      joined_at TEXT NOT NULL,
      last_checked_at TEXT NOT NULL,
      left_at TEXT,
      eligible_seconds INTEGER NOT NULL DEFAULT 0,
      rewarded_amount INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_voice_reward_sessions_active
      ON voice_reward_sessions (guild_id, status);

    CREATE TABLE IF NOT EXISTS voice_reward_grants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      session_id INTEGER NOT NULL,
      transaction_id INTEGER NOT NULL,
      amount INTEGER NOT NULL CHECK (amount >= 0),
      window_key TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES voice_reward_sessions(id),
      FOREIGN KEY (transaction_id) REFERENCES transactions(id)
    );

    CREATE TABLE IF NOT EXISTS rental_voice_settings (
      guild_id TEXT PRIMARY KEY,
      purchase_mode TEXT NOT NULL DEFAULT 'create_payment',
      price_amount INTEGER NOT NULL DEFAULT 0 CHECK (price_amount >= 0),
      duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (duration_minutes > 0),
      extension_price_amount INTEGER NOT NULL DEFAULT 0 CHECK (extension_price_amount >= 0),
      extension_duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (extension_duration_minutes > 0),
      delete_when_empty_minutes INTEGER NOT NULL DEFAULT 30 CHECK (delete_when_empty_minutes >= 0),
      category_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rental_voice_credits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      remaining_minutes INTEGER NOT NULL DEFAULT 0 CHECK (remaining_minutes >= 0),
      transaction_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (transaction_id) REFERENCES transactions(id)
    );

    CREATE TABLE IF NOT EXISTS rental_voice_channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      channel_id TEXT,
      name TEXT NOT NULL,
      purchase_mode TEXT NOT NULL,
      started_at TEXT,
      expires_at TEXT,
      last_empty_at TEXT,
      status TEXT NOT NULL,
      created_transaction_id INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (created_transaction_id) REFERENCES transactions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_rental_voice_channels_guild_owner
      ON rental_voice_channels (guild_id, owner_user_id, status);

    CREATE TABLE IF NOT EXISTS rental_voice_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      rental_voice_channel_id INTEGER,
      type TEXT NOT NULL,
      actor_user_id TEXT NOT NULL,
      target_user_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (rental_voice_channel_id) REFERENCES rental_voice_channels(id)
    );

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      actor_user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_user_id TEXT,
      reason TEXT NOT NULL,
      before_json TEXT NOT NULL DEFAULT '{}',
      after_json TEXT NOT NULL DEFAULT '{}',
      details_json TEXT NOT NULL DEFAULT '{}',
      discord_channel_id TEXT,
      discord_message_id TEXT,
      created_at TEXT NOT NULL
    );
  `);
}
