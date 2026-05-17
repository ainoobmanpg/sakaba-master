import type { SqliteDatabase } from "./database.js";

export interface Migration {
  version: number;
  name: string;
  up(db: SqliteDatabase): void;
}

const migrations: Migration[] = [
  {
    version: 1,
    name: "baseline_initial_schema",
    up: () => {
      // Existing databases already have the initial schema after applySchema().
    }
  },
  {
    version: 2,
    name: "unique_active_voice_reward_sessions",
    up: (db) => {
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE voice_reward_sessions
         SET status = CASE WHEN rewarded_amount > 0 THEN 'reward_calculated' ELSE 'ended' END,
             left_at = COALESCE(left_at, ?),
             updated_at = ?
         WHERE status = 'active'
           AND id NOT IN (
             SELECT MAX(id)
             FROM voice_reward_sessions
             WHERE status = 'active'
             GROUP BY guild_id, user_id
           )`
      ).run(now, now);
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_reward_sessions_one_active_user
          ON voice_reward_sessions (guild_id, user_id)
          WHERE status = 'active';
      `);
    }
  },
  {
    version: 3,
    name: "admin_audit_discord_log_columns",
    up: (db) => {
      addColumnIfMissing(db, "admin_audit_logs", "discord_channel_id", "TEXT");
      addColumnIfMissing(db, "admin_audit_logs", "discord_message_id", "TEXT");
    }
  }
];

function addColumnIfMissing(db: SqliteDatabase, tableName: string, columnName: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (columns.some((column) => column.name === columnName)) return;
  db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
}

export function applyMigrations(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set(
    (
      db.prepare("SELECT version FROM schema_migrations").all() as Array<{
        version: number;
      }>
    ).map((row) => row.version)
  );

  const run = db.transaction(() => {
    for (const migration of migrations) {
      if (applied.has(migration.version)) continue;
      migration.up(db);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        migration.version,
        migration.name,
        new Date().toISOString()
      );
    }
  });
  run();
}

export function listMigrations(): Array<Omit<Migration, "up">> {
  return migrations.map(({ version, name }) => ({ version, name }));
}

export function getPendingMigrations(db: SqliteDatabase): Array<Omit<Migration, "up">> {
  const hasMigrationsTable = db
    .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get() as { count: number };
  if (hasMigrationsTable.count === 0) {
    return listMigrations();
  }

  const applied = new Set(
    (
      db.prepare("SELECT version FROM schema_migrations").all() as Array<{
        version: number;
      }>
    ).map((row) => row.version)
  );
  return listMigrations().filter((migration) => !applied.has(migration.version));
}
