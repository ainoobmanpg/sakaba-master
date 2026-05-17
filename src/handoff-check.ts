import "dotenv/config";

import Database from "better-sqlite3";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseJsonArray } from "./shared/json.js";

interface CliOptions {
  databasePath: string | null;
  jsonPath: string | null;
}

export interface HandoffSnapshot {
  generatedAt: string;
  database: {
    fileName: string;
    readonly: true;
  };
  schemaMigrations: Array<{
    version: number;
    name: string;
    appliedAt: string;
  }>;
  guildSettings: {
    guildCount: number;
    guilds: Array<{
      guildId: string;
      appName: string;
      botDisplayName: string;
      currencyName: string;
      logChannelConfigured: boolean;
      adminRoleCount: number;
      createdAt: string;
      updatedAt: string;
    }>;
  };
  balances: {
    wallets: AccountSummary;
    bankAccounts: AccountSummary;
  };
  transactions: CountSummary;
  adminAuditLogs: CountSummary;
  rentalVoiceChannels: {
    totalCount: number;
    byGuild: Array<{ guildId: string; count: number }>;
    byStatus: Array<{ status: string; count: number }>;
    byGuildStatus: Array<{ guildId: string; status: string; count: number }>;
  };
  rentalVoiceEvents: CountSummary;
  voiceRewardSessions: {
    totalCount: number;
    activeCount: number;
    activeByGuild: Array<{ guildId: string; count: number }>;
  };
}

interface AccountSummary {
  accountCount: number;
  totalBalance: number;
  frozenCount: number;
  byGuild: Array<{
    guildId: string;
    accountCount: number;
    totalBalance: number;
    frozenCount: number;
  }>;
}

interface CountSummary {
  totalCount: number;
  byGuild: Array<{ guildId: string; count: number }>;
}

interface CountRow {
  count: number;
}

interface GuildCountRow extends CountRow {
  guild_id: string;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const databasePath = options.databasePath ?? process.env.DATABASE_PATH ?? null;
  if (!databasePath) {
    throw new Error("--database または DATABASE_PATH を指定してください。");
  }

  const snapshot = collectHandoffSnapshot(databasePath);
  printConsoleSummary(snapshot);

  if (options.jsonPath) {
    await writeJson(options.jsonPath, snapshot);
    console.log(`JSONレポートを書き出しました: ${options.jsonPath}`);
  }
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    databasePath: null,
    jsonPath: null
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") {
      continue;
    }
    if (arg === "--database") {
      options.databasePath = requireValue(args, index, "--database");
      index += 1;
      continue;
    }
    if (arg.startsWith("--database=")) {
      options.databasePath = arg.slice("--database=".length);
      continue;
    }
    if (arg === "--json") {
      options.jsonPath = requireValue(args, index, "--json");
      index += 1;
      continue;
    }
    if (arg.startsWith("--json=")) {
      options.jsonPath = arg.slice("--json=".length);
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }
    throw new Error(`未対応の引数です: ${arg}`);
  }

  return options;
}

function requireValue(args: string[], index: number, optionName: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${optionName} の値を指定してください。`);
  }
  return value;
}

function printHelp(): void {
  console.log(
    [
      "使い方: pnpm handoff-check -- --database sakaba-master.sqlite [--json reports/handoff.json]",
      "",
      "SQLite DBを読み取り専用で開き、稼働譲渡前後の比較に使う件数と合計を出力します。",
      "--database を省略した場合は DATABASE_PATH を使います。"
    ].join("\n")
  );
}

export function collectHandoffSnapshot(databasePath: string, generatedAt = new Date().toISOString()): HandoffSnapshot {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    return {
      generatedAt,
      database: {
        fileName: path.basename(databasePath),
        readonly: true
      },
      schemaMigrations: collectSchemaMigrations(db),
      guildSettings: collectGuildSettings(db),
      balances: {
        wallets: collectAccountSummary(db, "wallets"),
        bankAccounts: collectAccountSummary(db, "bank_accounts")
      },
      transactions: collectCountSummary(db, "transactions"),
      adminAuditLogs: collectCountSummary(db, "admin_audit_logs"),
      rentalVoiceChannels: collectRentalVoiceChannels(db),
      rentalVoiceEvents: collectCountSummary(db, "rental_voice_events"),
      voiceRewardSessions: collectVoiceRewardSessions(db)
    };
  } finally {
    db.close();
  }
}

function collectSchemaMigrations(db: Database.Database): HandoffSnapshot["schemaMigrations"] {
  if (!tableExists(db, "schema_migrations")) {
    return [];
  }
  return db
    .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version")
    .all()
    .map((row) => {
      const typed = row as { version: number; name: string; applied_at: string };
      return {
        version: typed.version,
        name: typed.name,
        appliedAt: typed.applied_at
      };
    });
}

function tableExists(db: Database.Database, tableName: string): boolean {
  const row = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName) as CountRow;
  return row.count > 0;
}

function collectGuildSettings(db: Database.Database): HandoffSnapshot["guildSettings"] {
  const guilds = db
    .prepare(
      `SELECT guild_id, app_name, bot_display_name, currency_name,
              log_channel_id, admin_role_ids_json, created_at, updated_at
       FROM guild_settings
       ORDER BY guild_id`
    )
    .all()
    .map((row) => {
      const typed = row as {
        guild_id: string;
        app_name: string;
        bot_display_name: string;
        currency_name: string;
        log_channel_id: string | null;
        admin_role_ids_json: string;
        created_at: string;
        updated_at: string;
      };
      return {
        guildId: typed.guild_id,
        appName: typed.app_name,
        botDisplayName: typed.bot_display_name,
        currencyName: typed.currency_name,
        logChannelConfigured: Boolean(typed.log_channel_id),
        adminRoleCount: parseJsonArray(typed.admin_role_ids_json).length,
        createdAt: typed.created_at,
        updatedAt: typed.updated_at
      };
    });

  return {
    guildCount: guilds.length,
    guilds
  };
}

function collectAccountSummary(db: Database.Database, tableName: "wallets" | "bank_accounts"): AccountSummary {
  const total = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(balance), 0) AS total_balance, COALESCE(SUM(is_frozen), 0) AS frozen_count FROM ${tableName}`).get() as {
    count: number;
    total_balance: number;
    frozen_count: number;
  };
  const byGuild = db
    .prepare(
      `SELECT guild_id, COUNT(*) AS count, COALESCE(SUM(balance), 0) AS total_balance, COALESCE(SUM(is_frozen), 0) AS frozen_count
       FROM ${tableName}
       GROUP BY guild_id
       ORDER BY guild_id`
    )
    .all()
    .map((row) => {
      const typed = row as { guild_id: string; count: number; total_balance: number; frozen_count: number };
      return {
        guildId: typed.guild_id,
        accountCount: typed.count,
        totalBalance: typed.total_balance,
        frozenCount: typed.frozen_count
      };
    });

  return {
    accountCount: total.count,
    totalBalance: total.total_balance,
    frozenCount: total.frozen_count,
    byGuild
  };
}

function collectCountSummary(db: Database.Database, tableName: "transactions" | "admin_audit_logs" | "rental_voice_events"): CountSummary {
  const total = db.prepare(`SELECT COUNT(*) AS count FROM ${tableName}`).get() as CountRow;
  const byGuild = db
    .prepare(`SELECT guild_id, COUNT(*) AS count FROM ${tableName} GROUP BY guild_id ORDER BY guild_id`)
    .all()
    .map(mapGuildCount);
  return {
    totalCount: total.count,
    byGuild
  };
}

function collectRentalVoiceChannels(db: Database.Database): HandoffSnapshot["rentalVoiceChannels"] {
  const total = db.prepare("SELECT COUNT(*) AS count FROM rental_voice_channels").get() as CountRow;
  const byGuild = db
    .prepare("SELECT guild_id, COUNT(*) AS count FROM rental_voice_channels GROUP BY guild_id ORDER BY guild_id")
    .all()
    .map(mapGuildCount);
  const byStatus = db
    .prepare("SELECT status, COUNT(*) AS count FROM rental_voice_channels GROUP BY status ORDER BY status")
    .all()
    .map((row) => {
      const typed = row as { status: string; count: number };
      return {
        status: typed.status,
        count: typed.count
      };
    });
  const byGuildStatus = db
    .prepare(
      `SELECT guild_id, status, COUNT(*) AS count
       FROM rental_voice_channels
       GROUP BY guild_id, status
       ORDER BY guild_id, status`
    )
    .all()
    .map((row) => {
      const typed = row as { guild_id: string; status: string; count: number };
      return {
        guildId: typed.guild_id,
        status: typed.status,
        count: typed.count
      };
    });

  return {
    totalCount: total.count,
    byGuild,
    byStatus,
    byGuildStatus
  };
}

function collectVoiceRewardSessions(db: Database.Database): HandoffSnapshot["voiceRewardSessions"] {
  const total = db.prepare("SELECT COUNT(*) AS count FROM voice_reward_sessions").get() as CountRow;
  const active = db.prepare("SELECT COUNT(*) AS count FROM voice_reward_sessions WHERE status = 'active'").get() as CountRow;
  const activeByGuild = db
    .prepare(
      `SELECT guild_id, COUNT(*) AS count
       FROM voice_reward_sessions
       WHERE status = 'active'
       GROUP BY guild_id
       ORDER BY guild_id`
    )
    .all()
    .map(mapGuildCount);

  return {
    totalCount: total.count,
    activeCount: active.count,
    activeByGuild
  };
}

function mapGuildCount(row: unknown): { guildId: string; count: number } {
  const typed = row as GuildCountRow;
  return {
    guildId: typed.guild_id,
    count: typed.count
  };
}

function printConsoleSummary(snapshot: HandoffSnapshot): void {
  const lines = [
    "handoff-check summary",
    `generatedAt: ${snapshot.generatedAt}`,
    `database: ${snapshot.database.fileName} (readonly)`,
    `guilds: ${snapshot.guildSettings.guildCount}`,
    `wallets: accounts=${snapshot.balances.wallets.accountCount}, total=${snapshot.balances.wallets.totalBalance}`,
    `bank_accounts: accounts=${snapshot.balances.bankAccounts.accountCount}, total=${snapshot.balances.bankAccounts.totalBalance}`,
    `transactions: ${snapshot.transactions.totalCount}`,
    `admin_audit_logs: ${snapshot.adminAuditLogs.totalCount}`,
    `rental_voice_channels: ${snapshot.rentalVoiceChannels.totalCount}`,
    `rental_voice_events: ${snapshot.rentalVoiceEvents.totalCount}`,
    `active_voice_reward_sessions: ${snapshot.voiceRewardSessions.activeCount}`
  ];
  console.log(lines.join("\n"));
}

export async function writeJson(jsonPath: string, snapshot: unknown): Promise<void> {
  const directory = path.dirname(jsonPath);
  if (directory && directory !== ".") {
    await mkdir(directory, { recursive: true });
  }
  await writeFile(jsonPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
