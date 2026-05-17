import Database from "better-sqlite3";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runDbMigration } from "../src/db-migrate.js";
import { applySchema } from "../src/db/schema.js";
import { stringifyJson } from "../src/shared/json.js";

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("db-migrate", () => {
  it("dry-run collects pending migrations without writing backups or reports", async () => {
    const directory = await createTempDirectory();
    const databasePath = path.join(directory, "sakaba-master.sqlite");
    createSchemaOnlyDatabase(databasePath);

    const result = await runDbMigration({
      databasePath,
      backupDir: path.join(directory, "backups"),
      reportsDir: path.join(directory, "reports"),
      dryRun: true,
      generatedAt: "2026-05-17T00:00:00.000Z"
    });

    expect(result.mode).toBe("dry-run");
    expect(result.pendingMigrations.map((migration) => migration.version)).toEqual([1, 2, 3]);
    await expect(access(result.backupPath)).rejects.toThrow();
    await expect(readdir(path.join(directory, "reports"))).rejects.toThrow();

    const db = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      expect(db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get()).toEqual({ count: 0 });
    } finally {
      db.close();
    }
  });

  it("apply writes a backup, before/after snapshots, and comparison report", async () => {
    const directory = await createTempDirectory();
    const databasePath = path.join(directory, "sakaba-master.sqlite");
    createSchemaOnlyDatabase(databasePath);

    const result = await runDbMigration({
      databasePath,
      backupDir: path.join(directory, "backups"),
      reportsDir: path.join(directory, "reports"),
      apply: true,
      confirmedWritesDb: true,
      generatedAt: "2026-05-17T00:00:00.000Z"
    });

    expect(result.mode).toBe("apply");
    expect(result.pendingMigrations.map((migration) => migration.version)).toEqual([1, 2, 3]);
    await expect(access(result.backupPath)).resolves.toBeUndefined();
    await expect(access(result.reportPaths.before)).resolves.toBeUndefined();
    await expect(access(result.reportPaths.after)).resolves.toBeUndefined();
    await expect(access(result.reportPaths.comparison)).resolves.toBeUndefined();
    expect(result.comparison?.dangerous).toEqual([]);
    expect(result.comparison?.warnings.map((warning) => warning.code)).toContain("schema_migrations_changed");
    expect(result.comparison?.warnings.map((warning) => warning.code)).toContain("active_voice_reward_sessions_changed");

    const afterReport = JSON.parse(await readFile(result.reportPaths.after, "utf8")) as {
      schemaMigrations: Array<{ version: number }>;
      voiceRewardSessions: { activeCount: number };
    };
    expect(afterReport.schemaMigrations.map((migration) => migration.version)).toEqual([1, 2, 3]);
    expect(afterReport.voiceRewardSessions.activeCount).toBe(1);
  });

  it("fails when the database file does not exist", async () => {
    const directory = await createTempDirectory();
    await expect(
      runDbMigration({
        databasePath: path.join(directory, "missing.sqlite"),
        dryRun: true
      })
    ).rejects.toThrow();
  });

  it("does not write when apply confirmation is missing", async () => {
    const directory = await createTempDirectory();
    const databasePath = path.join(directory, "sakaba-master.sqlite");
    createSchemaOnlyDatabase(databasePath);

    await expect(
      runDbMigration({
        databasePath,
        backupDir: path.join(directory, "backups"),
        reportsDir: path.join(directory, "reports"),
        apply: true,
        generatedAt: "2026-05-17T00:00:00.000Z"
      })
    ).rejects.toThrow("--i-understand-this-writes-db");
    await expect(readdir(path.join(directory, "backups"))).rejects.toThrow();
  });

  it("stops apply when the service is active unless explicitly allowed", async () => {
    const directory = await createTempDirectory();
    const databasePath = path.join(directory, "sakaba-master.sqlite");
    createSchemaOnlyDatabase(databasePath);

    await expect(
      runDbMigration({
        databasePath,
        backupDir: path.join(directory, "backups"),
        reportsDir: path.join(directory, "reports"),
        apply: true,
        confirmedWritesDb: true,
        serviceState: "active",
        generatedAt: "2026-05-17T00:00:00.000Z"
      })
    ).rejects.toThrow("active");
    await expect(readdir(path.join(directory, "backups"))).rejects.toThrow();

    const result = await runDbMigration({
      databasePath,
      backupDir: path.join(directory, "backups"),
      reportsDir: path.join(directory, "reports"),
      apply: true,
      confirmedWritesDb: true,
      allowRunningService: true,
      serviceState: "active",
      generatedAt: "2026-05-17T00:00:00.000Z"
    });

    expect(result.mode).toBe("apply");
  });

  it("stops apply when the service is not fully inactive", async () => {
    const directory = await createTempDirectory();
    const databasePath = path.join(directory, "sakaba-master.sqlite");
    createSchemaOnlyDatabase(databasePath);

    await expect(
      runDbMigration({
        databasePath,
        backupDir: path.join(directory, "backups"),
        reportsDir: path.join(directory, "reports"),
        apply: true,
        confirmedWritesDb: true,
        serviceState: "not-inactive",
        generatedAt: "2026-05-17T00:00:00.000Z"
      })
    ).rejects.toThrow("inactive");
    await expect(readdir(path.join(directory, "backups"))).rejects.toThrow();
  });

  it("does not require a service check for dry-run", async () => {
    const directory = await createTempDirectory();
    const databasePath = path.join(directory, "sakaba-master.sqlite");
    createSchemaOnlyDatabase(databasePath);

    const result = await runDbMigration({
      databasePath,
      backupDir: path.join(directory, "backups"),
      reportsDir: path.join(directory, "reports"),
      dryRun: true,
      serviceState: "active",
      generatedAt: "2026-05-17T00:00:00.000Z"
    });

    expect(result.mode).toBe("dry-run");
  });

  it("keeps confirmation-only execution as dry-run without writing", async () => {
    const directory = await createTempDirectory();
    const databasePath = path.join(directory, "sakaba-master.sqlite");
    createSchemaOnlyDatabase(databasePath);

    const result = await runDbMigration({
      databasePath,
      backupDir: path.join(directory, "backups"),
      reportsDir: path.join(directory, "reports"),
      confirmedWritesDb: true,
      generatedAt: "2026-05-17T00:00:00.000Z"
    });

    expect(result.mode).toBe("dry-run");
    await expect(readdir(path.join(directory, "backups"))).rejects.toThrow();
  });

  it("does not expose known secret, raw channel and role values, or absolute DB path in reports", async () => {
    const directory = await createTempDirectory();
    const databasePath = path.join(directory, "secret-check.sqlite");
    createSchemaOnlyDatabase(databasePath);

    const result = await runDbMigration({
      databasePath,
      backupDir: path.join(directory, "backups"),
      reportsDir: path.join(directory, "reports"),
      apply: true,
      confirmedWritesDb: true,
      generatedAt: "2026-05-17T00:00:00.000Z"
    });

    const combinedReports = (
      await Promise.all([
        readFile(result.reportPaths.before, "utf8"),
        readFile(result.reportPaths.after, "utf8"),
        readFile(result.reportPaths.comparison, "utf8")
      ])
    ).join("\n");

    expect(combinedReports).not.toContain("super-secret-token");
    expect(combinedReports).not.toContain("log-channel-id");
    expect(combinedReports).not.toContain("admin-role-1");
    expect(combinedReports).not.toContain("voice-channel-1");
    expect(combinedReports).not.toContain(databasePath);
  });
});

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sakaba-db-migrate-"));
  tempDirectories.push(directory);
  return directory;
}

function createSchemaOnlyDatabase(databasePath: string): void {
  const db = new Database(databasePath);
  try {
    applySchema(db);
    seedDatabase(db);
  } finally {
    db.close();
  }
}

function seedDatabase(db: Database.Database): void {
  const now = "2026-05-17T00:00:00.000Z";
  db.prepare(
    `INSERT INTO guild_settings (
      guild_id, app_name, bot_display_name, currency_name, log_channel_id,
      admin_role_ids_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "酒場のマスター", "酒場のマスター", "ゴールド", "log-channel-id", stringifyJson(["admin-role-1"]), now, now);
  db.prepare(
    `INSERT INTO wallets (
      guild_id, user_id, balance, is_frozen, freeze_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "alice", 500, 0, null, now, now);
  db.prepare(
    `INSERT INTO bank_accounts (
      guild_id, user_id, balance, is_frozen, freeze_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "alice", 300, 0, null, now, now);
  db.prepare(
    `INSERT INTO transactions (
      guild_id, type, from_user_id, to_user_id, wallet_delta, bank_delta,
      amount, currency_name_snapshot, reason, actor_user_id, source, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "admin_grant", null, "alice", 500, 0, 500, "ゴールド", "super-secret-token is not reported", "admin", "admin", now);
  db.prepare(
    `INSERT INTO admin_audit_logs (
      guild_id, actor_user_id, action, target_user_id, reason,
      before_json, after_json, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "admin", "admin_balance_grant", "alice", "初期付与", "{}", "{}", "{}", now);
  db.prepare(
    `INSERT INTO rental_voice_channels (
      guild_id, owner_user_id, channel_id, name, purchase_mode, started_at,
      expires_at, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "alice", "voice-channel-1", "alice-vc", "create_payment", now, now, "active", now, now);
  db.prepare(
    `INSERT INTO rental_voice_events (
      guild_id, rental_voice_channel_id, type, actor_user_id, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`
  ).run("guild", 1, "created", "alice", "{}", now);
  db.prepare(
    `INSERT INTO voice_reward_sessions (
      guild_id, user_id, voice_channel_id, joined_at, last_checked_at,
      left_at, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "alice", "voice-channel-1", now, now, null, "active", now, now, "guild", "alice", "voice-channel-1", now, now, null, "active", now, now);
}
