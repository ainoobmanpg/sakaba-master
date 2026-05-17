import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations.js";
import { applySchema } from "../src/db/schema.js";
import { openMemoryDatabase } from "../src/db/database.js";

describe("database migrations", () => {
  it("records baseline and follow-up migrations for new databases", () => {
    const db = openMemoryDatabase();

    expect(db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all()).toEqual([
      { version: 1, name: "baseline_initial_schema" },
      { version: 2, name: "unique_active_voice_reward_sessions" },
      { version: 3, name: "admin_audit_discord_log_columns" }
    ]);
  });

  it("baselines existing schema and deduplicates active voice reward sessions safely", () => {
    const db = new Database(":memory:");
    applySchema(db);
    db.prepare(
      `INSERT INTO voice_reward_sessions (
        guild_id, user_id, voice_channel_id, joined_at, last_checked_at,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
    ).run("guild", "alice", "voice-1", "2026-05-13T00:00:00.000Z", "2026-05-13T00:00:00.000Z", "2026-05-13T00:00:00.000Z", "2026-05-13T00:00:00.000Z");
    db.prepare(
      `INSERT INTO voice_reward_sessions (
        guild_id, user_id, voice_channel_id, joined_at, last_checked_at,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
    ).run("guild", "alice", "voice-2", "2026-05-13T00:01:00.000Z", "2026-05-13T00:01:00.000Z", "2026-05-13T00:01:00.000Z", "2026-05-13T00:01:00.000Z");

    applyMigrations(db);

    expect(db.prepare("SELECT COUNT(*) AS count FROM voice_reward_sessions WHERE status = 'active'").get()).toEqual({ count: 1 });
    expect(() =>
      db
        .prepare(
          `INSERT INTO voice_reward_sessions (
            guild_id, user_id, voice_channel_id, joined_at, last_checked_at,
            status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
        )
        .run("guild", "alice", "voice-3", "2026-05-13T00:02:00.000Z", "2026-05-13T00:02:00.000Z", "2026-05-13T00:02:00.000Z", "2026-05-13T00:02:00.000Z")
    ).toThrow();
  });

  it("adds Discord log columns to existing admin audit tables", () => {
    const db = new Database(":memory:");
    applySchema(db);
    db.exec(`
      ALTER TABLE admin_audit_logs RENAME TO admin_audit_logs_new_schema;
      CREATE TABLE admin_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        actor_user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target_user_id TEXT,
        reason TEXT NOT NULL,
        before_json TEXT NOT NULL DEFAULT '{}',
        after_json TEXT NOT NULL DEFAULT '{}',
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      DROP TABLE admin_audit_logs_new_schema;
    `);

    applyMigrations(db);

    const columns = db.prepare("PRAGMA table_info(admin_audit_logs)").all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toEqual(expect.arrayContaining(["discord_channel_id", "discord_message_id"]));
  });
});
