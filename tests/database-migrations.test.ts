import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations.js";
import { applySchema } from "../src/db/schema.js";
import { openMemoryDatabase } from "../src/db/database.js";

describe("database migrations", () => {
  it("records baseline and active-session uniqueness migrations for new databases", () => {
    const db = openMemoryDatabase();

    expect(db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all()).toEqual([
      { version: 1, name: "baseline_initial_schema" },
      { version: 2, name: "unique_active_voice_reward_sessions" }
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
});
