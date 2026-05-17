import Database from "better-sqlite3";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations.js";
import { applySchema } from "../src/db/schema.js";
import { collectHandoffSnapshot } from "../src/handoff-check.js";
import { stringifyJson } from "../src/shared/json.js";

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("handoff-check", () => {
  it("collects readonly migration, settings, balance, audit, rental, and voice reward summaries", async () => {
    const databasePath = await createTempDatabase("sakaba-master.sqlite");
    const db = new Database(databasePath);
    try {
      applySchema(db);
      applyMigrations(db);
      seedDatabase(db);
    } finally {
      db.close();
    }

    const snapshot = collectHandoffSnapshot(databasePath, "2026-05-17T00:00:00.000Z");

    expect(snapshot).toMatchObject({
      generatedAt: "2026-05-17T00:00:00.000Z",
      database: {
        fileName: "sakaba-master.sqlite",
        readonly: true
      },
      guildSettings: {
        guildCount: 1,
        guilds: [
          {
            guildId: "guild",
            appName: "酒場のマスター",
            botDisplayName: "酒場のマスター",
            currencyName: "ゴールド",
            logChannelConfigured: true,
            adminRoleCount: 2
          }
        ]
      },
      balances: {
        wallets: {
          accountCount: 2,
          totalBalance: 700,
          frozenCount: 1,
          byGuild: [{ guildId: "guild", accountCount: 2, totalBalance: 700, frozenCount: 1 }]
        },
        bankAccounts: {
          accountCount: 1,
          totalBalance: 300,
          frozenCount: 0,
          byGuild: [{ guildId: "guild", accountCount: 1, totalBalance: 300, frozenCount: 0 }]
        }
      },
      transactions: {
        totalCount: 2,
        byGuild: [{ guildId: "guild", count: 2 }]
      },
      adminAuditLogs: {
        totalCount: 1,
        byGuild: [{ guildId: "guild", count: 1 }]
      },
      rentalVoiceChannels: {
        totalCount: 2,
        byGuild: [{ guildId: "guild", count: 2 }],
        byStatus: [
          { status: "active", count: 1 },
          { status: "expired", count: 1 }
        ],
        byGuildStatus: [
          { guildId: "guild", status: "active", count: 1 },
          { guildId: "guild", status: "expired", count: 1 }
        ]
      },
      rentalVoiceEvents: {
        totalCount: 1,
        byGuild: [{ guildId: "guild", count: 1 }]
      },
      voiceRewardSessions: {
        totalCount: 2,
        activeCount: 1,
        activeByGuild: [{ guildId: "guild", count: 1 }]
      }
    });
    expect(snapshot.schemaMigrations.map((migration) => migration.version)).toEqual([1, 2, 3]);
  });

  it("fails when the database file does not exist", async () => {
    const directory = await createTempDirectory();
    expect(() => collectHandoffSnapshot(path.join(directory, "missing.sqlite"))).toThrow();
  });

  it("treats missing schema_migrations as an empty migration list", async () => {
    const databasePath = await createTempDatabase("legacy.sqlite");
    const db = new Database(databasePath);
    try {
      applySchema(db);
      db.prepare("DROP TABLE schema_migrations").run();
      seedDatabase(db);
    } finally {
      db.close();
    }

    const snapshot = collectHandoffSnapshot(databasePath, "2026-05-17T00:00:00.000Z");

    expect(snapshot.schemaMigrations).toEqual([]);
    expect(snapshot.transactions.totalCount).toBe(2);
  });

  it("does not expose known secret or raw channel and role values in JSON output", async () => {
    const databasePath = await createTempDatabase("secret-check.sqlite");
    const db = new Database(databasePath);
    try {
      applySchema(db);
      applyMigrations(db);
      seedDatabase(db);
    } finally {
      db.close();
    }

    const snapshot = collectHandoffSnapshot(databasePath);
    const json = JSON.stringify(snapshot);

    expect(json).not.toContain("super-secret-token");
    expect(json).not.toContain("log-channel-id");
    expect(json).not.toContain("admin-role-1");
    expect(json).not.toContain(databasePath);
  });
});

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sakaba-handoff-check-"));
  tempDirectories.push(directory);
  return directory;
}

async function createTempDatabase(fileName: string): Promise<string> {
  const directory = await createTempDirectory();
  return path.join(directory, fileName);
}

function seedDatabase(db: Database.Database): void {
  const now = "2026-05-17T00:00:00.000Z";
  db.prepare(
    `INSERT INTO guild_settings (
      guild_id, app_name, bot_display_name, currency_name, log_channel_id,
      admin_role_ids_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "酒場のマスター", "酒場のマスター", "ゴールド", "log-channel-id", stringifyJson(["admin-role-1", "admin-role-2"]), now, now);
  db.prepare(
    `INSERT INTO wallets (
      guild_id, user_id, balance, is_frozen, freeze_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "alice", 500, 0, null, now, now, "guild", "bob", 200, 1, "調査", now, now);
  db.prepare(
    `INSERT INTO bank_accounts (
      guild_id, user_id, balance, is_frozen, freeze_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run("guild", "alice", 300, 0, null, now, now);
  db.prepare(
    `INSERT INTO transactions (
      guild_id, type, from_user_id, to_user_id, wallet_delta, bank_delta,
      amount, currency_name_snapshot, reason, actor_user_id, source, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    "guild",
    "admin_grant",
    null,
    "alice",
    500,
    0,
    500,
    "ゴールド",
    "super-secret-token is not stored in reports",
    "admin",
    "admin",
    now,
    "guild",
    "bank_deposit",
    "alice",
    null,
    -300,
    300,
    300,
    "ゴールド",
    "預入",
    "alice",
    "user",
    now
  );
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
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    "guild",
    "alice",
    "voice-channel-1",
    "alice-vc",
    "create_payment",
    now,
    now,
    "active",
    now,
    now,
    "guild",
    "bob",
    "voice-channel-2",
    "bob-vc",
    "create_payment",
    now,
    now,
    "expired",
    now,
    now
  );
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
  ).run("guild", "alice", "voice-channel-1", now, now, null, "active", now, now, "guild", "bob", "voice-channel-2", now, now, now, "ended", now, now);
}
