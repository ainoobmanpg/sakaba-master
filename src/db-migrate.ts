import "dotenv/config";

import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { applyMigrations, getPendingMigrations } from "./db/migrations.js";
import { applySchema } from "./db/schema.js";
import { collectHandoffSnapshot, type HandoffSnapshot, writeJson } from "./handoff-check.js";

const execFileAsync = promisify(execFile);
type ServiceState = "active" | "inactive" | "unknown" | "not-inactive";

interface CliOptions {
  databasePath: string | null;
  backupDir: string | null;
  reportsDir: string | null;
  mode: "dry-run" | "apply";
  confirmedWritesDb: boolean;
  allowRunningService: boolean;
  serviceName: string;
}

export interface DbMigrateOptions {
  databasePath: string;
  backupDir?: string;
  reportsDir?: string;
  dryRun?: boolean;
  apply?: boolean;
  confirmedWritesDb?: boolean;
  allowRunningService?: boolean;
  serviceName?: string;
  serviceState?: ServiceState;
  generatedAt?: string;
}

export interface DbMigrateResult {
  mode: "dry-run" | "apply";
  databaseFileName: string;
  backupPath: string;
  reportsDir: string;
  pendingMigrations: Array<{ version: number; name: string }>;
  reportPaths: {
    before: string;
    after: string;
    comparison: string;
  };
  comparison?: DbMigrationComparison;
}

export interface DbMigrationComparison {
  generatedAt: string;
  dangerous: Array<{ code: string; message: string; before: number; after: number }>;
  warnings: Array<{ code: string; message: string; before: unknown; after: unknown }>;
  summary: {
    walletTotalBalance: { before: number; after: number };
    bankTotalBalance: { before: number; after: number };
    transactionsTotalCount: { before: number; after: number };
    adminAuditLogsTotalCount: { before: number; after: number };
    guildCount: { before: number; after: number };
    rentalVoiceChannelsTotalCount: { before: number; after: number };
    schemaMigrationVersions: { before: number[]; after: number[] };
    activeVoiceRewardSessions: { before: number; after: number };
    rentalVoiceChannelsByStatus: {
      before: Array<{ status: string; count: number }>;
      after: Array<{ status: string; count: number }>;
    };
  };
}

async function main(): Promise<void> {
  const cliOptions = parseArgs(process.argv.slice(2));
  const databasePath = cliOptions.databasePath ?? process.env.DATABASE_PATH ?? null;
  if (!databasePath) {
    throw new Error("--database または DATABASE_PATH を指定してください。");
  }

  const result = await runDbMigration({
    databasePath,
    backupDir: cliOptions.backupDir ?? undefined,
    reportsDir: cliOptions.reportsDir ?? undefined,
    dryRun: cliOptions.mode === "dry-run",
    apply: cliOptions.mode === "apply",
    confirmedWritesDb: cliOptions.confirmedWritesDb,
    allowRunningService: cliOptions.allowRunningService,
    serviceName: cliOptions.serviceName
  });
  printResult(result);
  if (result.comparison && result.comparison.dangerous.length > 0) {
    process.exitCode = 1;
  }
}

export async function runDbMigration(options: DbMigrateOptions): Promise<DbMigrateResult> {
  const mode = resolveMode(options);
  if (mode === "apply" && !options.confirmedWritesDb) {
    throw new Error("--apply でDBへ書き込むには --i-understand-this-writes-db が必要です。");
  }
  await assertServiceStoppedForApply(options, mode);

  await access(options.databasePath);
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const paths = resolvePaths(options.databasePath, options.backupDir, options.reportsDir, generatedAt);
  const pendingMigrations = readPendingMigrations(options.databasePath);

  if (mode === "dry-run") {
    collectHandoffSnapshot(options.databasePath, generatedAt);
    return {
      mode,
      databaseFileName: path.basename(options.databasePath),
      backupPath: paths.backupPath,
      reportsDir: paths.reportsDir,
      pendingMigrations,
      reportPaths: paths.reportPaths
    };
  }

  await mkdir(paths.backupDir, { recursive: true });
  await mkdir(paths.reportsDir, { recursive: true });
  await backupDatabase(options.databasePath, paths.backupPath);
  const before = collectHandoffSnapshot(paths.backupPath, generatedAt);
  await writeJson(paths.reportPaths.before, before);

  const db = new Database(options.databasePath, { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    applySchema(db);
    applyMigrations(db);
  } finally {
    db.close();
  }

  const after = collectHandoffSnapshot(options.databasePath, generatedAt);
  await writeJson(paths.reportPaths.after, after);
  const comparison = compareSnapshots(before, after, generatedAt);
  await writeJson(paths.reportPaths.comparison, comparison);

  return {
    mode,
    databaseFileName: path.basename(options.databasePath),
    backupPath: paths.backupPath,
    reportsDir: paths.reportsDir,
    pendingMigrations,
    reportPaths: paths.reportPaths,
    comparison
  };
}

function resolveMode(options: DbMigrateOptions): "dry-run" | "apply" {
  if (options.apply && options.dryRun) {
    throw new Error("--dry-run と --apply は同時に指定できません。");
  }
  return options.apply ? "apply" : "dry-run";
}

async function assertServiceStoppedForApply(options: DbMigrateOptions, mode: "dry-run" | "apply"): Promise<void> {
  if (mode !== "apply" || options.allowRunningService) return;
  const shouldCheckService = options.serviceState !== undefined || looksLikeProductionDatabasePath(options.databasePath);
  if (!shouldCheckService) return;

  const serviceName = options.serviceName ?? "sakaba-master.service";
  const state = options.serviceState ?? (await readSystemdServiceState(serviceName));
  if (state === "active" || state === "not-inactive") {
    throw new Error(
      `${serviceName} が inactive ではないため、DBマイグレーション apply を中止しました。サービス停止後に再実行するか、稼働中applyを理解している場合だけ --allow-running-service を指定してください。`
    );
  }
  if (state === "unknown") {
    console.warn(`${serviceName} の稼働状態を確認できませんでした。DBバックアップと停止状態を手動確認してください。`);
  }
}

function looksLikeProductionDatabasePath(databasePath: string): boolean {
  return path.resolve(databasePath).replaceAll("\\", "/").startsWith("/var/lib/sakaba-master/");
}

async function readSystemdServiceState(serviceName: string): Promise<ServiceState> {
  try {
    const { stdout } = await execFileAsync("systemctl", ["is-active", serviceName], { timeout: 5_000 });
    return parseSystemdServiceState(stdout);
  } catch (error) {
    const maybe = error as { stdout?: unknown };
    if (typeof maybe.stdout === "string" && maybe.stdout.trim()) {
      return parseSystemdServiceState(maybe.stdout);
    }
    return "unknown";
  }
}

function parseSystemdServiceState(stdout: string): ServiceState {
  const state = stdout.trim();
  if (state === "active" || state === "inactive") return state;
  return "not-inactive";
}

function readPendingMigrations(databasePath: string): Array<{ version: number; name: string }> {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    return getPendingMigrations(db);
  } finally {
    db.close();
  }
}

function resolvePaths(databasePath: string, backupDirOption: string | undefined, reportsDirOption: string | undefined, generatedAt: string) {
  const backupDir = backupDirOption ?? path.join(path.dirname(databasePath), "backups");
  const reportsDir = reportsDirOption ?? path.join("reports", "db-migrate");
  const stamp = generatedAt.replaceAll(":", "").replaceAll(".", "");
  const databaseBaseName = path.basename(databasePath, path.extname(databasePath));
  return {
    backupDir,
    reportsDir,
    backupPath: path.join(backupDir, `${databaseBaseName}.${stamp}.sqlite`),
    reportPaths: {
      before: path.join(reportsDir, `before.${stamp}.json`),
      after: path.join(reportsDir, `after.${stamp}.json`),
      comparison: path.join(reportsDir, `comparison.${stamp}.json`)
    }
  };
}

async function backupDatabase(databasePath: string, backupPath: string): Promise<void> {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(backupPath);
  } finally {
    db.close();
  }
}

export function compareSnapshots(before: HandoffSnapshot, after: HandoffSnapshot, generatedAt = new Date().toISOString()): DbMigrationComparison {
  const dangerous: DbMigrationComparison["dangerous"] = [];
  const warnings: DbMigrationComparison["warnings"] = [];

  addDangerIfLower(dangerous, "wallet_total_balance_decreased", "財布の合計残高が減っています。", before.balances.wallets.totalBalance, after.balances.wallets.totalBalance);
  addDangerIfLower(dangerous, "bank_total_balance_decreased", "銀行の合計残高が減っています。", before.balances.bankAccounts.totalBalance, after.balances.bankAccounts.totalBalance);
  addDangerIfLower(dangerous, "transactions_count_decreased", "transactions の件数が減っています。", before.transactions.totalCount, after.transactions.totalCount);
  addDangerIfLower(dangerous, "admin_audit_logs_count_decreased", "admin_audit_logs の件数が減っています。", before.adminAuditLogs.totalCount, after.adminAuditLogs.totalCount);
  addDangerIfLower(dangerous, "guild_count_decreased", "guild_settings のギルド数が減っています。", before.guildSettings.guildCount, after.guildSettings.guildCount);
  addDangerIfLower(
    dangerous,
    "rental_voice_channels_count_decreased",
    "rental_voice_channels の総件数が減っています。",
    before.rentalVoiceChannels.totalCount,
    after.rentalVoiceChannels.totalCount
  );

  addWarningIfChanged(
    warnings,
    "schema_migrations_changed",
    "schema_migrations の適用バージョンが変わっています。",
    before.schemaMigrations.map((migration) => migration.version),
    after.schemaMigrations.map((migration) => migration.version)
  );
  addWarningIfChanged(
    warnings,
    "active_voice_reward_sessions_changed",
    "active な voice_reward_sessions 件数が変わっています。",
    before.voiceRewardSessions.activeCount,
    after.voiceRewardSessions.activeCount
  );
  addWarningIfChanged(
    warnings,
    "rental_voice_channels_status_changed",
    "レンタルVCの status 別件数が変わっています。",
    before.rentalVoiceChannels.byStatus,
    after.rentalVoiceChannels.byStatus
  );

  return {
    generatedAt,
    dangerous,
    warnings,
    summary: {
      walletTotalBalance: { before: before.balances.wallets.totalBalance, after: after.balances.wallets.totalBalance },
      bankTotalBalance: { before: before.balances.bankAccounts.totalBalance, after: after.balances.bankAccounts.totalBalance },
      transactionsTotalCount: { before: before.transactions.totalCount, after: after.transactions.totalCount },
      adminAuditLogsTotalCount: { before: before.adminAuditLogs.totalCount, after: after.adminAuditLogs.totalCount },
      guildCount: { before: before.guildSettings.guildCount, after: after.guildSettings.guildCount },
      rentalVoiceChannelsTotalCount: { before: before.rentalVoiceChannels.totalCount, after: after.rentalVoiceChannels.totalCount },
      schemaMigrationVersions: {
        before: before.schemaMigrations.map((migration) => migration.version),
        after: after.schemaMigrations.map((migration) => migration.version)
      },
      activeVoiceRewardSessions: { before: before.voiceRewardSessions.activeCount, after: after.voiceRewardSessions.activeCount },
      rentalVoiceChannelsByStatus: {
        before: before.rentalVoiceChannels.byStatus,
        after: after.rentalVoiceChannels.byStatus
      }
    }
  };
}

function addDangerIfLower(
  dangerous: DbMigrationComparison["dangerous"],
  code: string,
  message: string,
  before: number,
  after: number
): void {
  if (after < before) {
    dangerous.push({ code, message, before, after });
  }
}

function addWarningIfChanged(
  warnings: DbMigrationComparison["warnings"],
  code: string,
  message: string,
  before: unknown,
  after: unknown
): void {
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    warnings.push({ code, message, before, after });
  }
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    databasePath: null,
    backupDir: null,
    reportsDir: null,
    mode: "dry-run",
    confirmedWritesDb: false,
    allowRunningService: false,
    serviceName: "sakaba-master.service"
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") continue;
    if (arg === "--database") {
      options.databasePath = requireValue(args, index, "--database");
      index += 1;
      continue;
    }
    if (arg.startsWith("--database=")) {
      options.databasePath = arg.slice("--database=".length);
      continue;
    }
    if (arg === "--backup-dir") {
      options.backupDir = requireValue(args, index, "--backup-dir");
      index += 1;
      continue;
    }
    if (arg.startsWith("--backup-dir=")) {
      options.backupDir = arg.slice("--backup-dir=".length);
      continue;
    }
    if (arg === "--reports-dir") {
      options.reportsDir = requireValue(args, index, "--reports-dir");
      index += 1;
      continue;
    }
    if (arg.startsWith("--reports-dir=")) {
      options.reportsDir = arg.slice("--reports-dir=".length);
      continue;
    }
    if (arg === "--dry-run") {
      if (options.mode === "apply") throw new Error("--dry-run と --apply は同時に指定できません。");
      options.mode = "dry-run";
      continue;
    }
    if (arg === "--apply") {
      if (options.mode === "dry-run" && args.includes("--dry-run")) throw new Error("--dry-run と --apply は同時に指定できません。");
      options.mode = "apply";
      continue;
    }
    if (arg === "--i-understand-this-writes-db") {
      options.confirmedWritesDb = true;
      continue;
    }
    if (arg === "--allow-running-service") {
      options.allowRunningService = true;
      continue;
    }
    if (arg === "--service-name") {
      options.serviceName = requireValue(args, index, "--service-name");
      index += 1;
      continue;
    }
    if (arg.startsWith("--service-name=")) {
      options.serviceName = arg.slice("--service-name=".length);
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
      "使い方:",
      "  pnpm db-migrate -- --database sakaba-master.sqlite --dry-run",
      "  pnpm db-migrate -- --database sakaba-master.sqlite --apply --i-understand-this-writes-db",
      "",
      "DBバックアップ、スキーママイグレーション、前後スナップショット、差分検証をまとめて実行します。",
      "--database を省略した場合は DATABASE_PATH を使います。既定は --dry-run です。",
      "本番DBらしいパスへの --apply では sakaba-master.service が active の場合に失敗します。",
      "稼働中applyを理解して進める場合だけ --allow-running-service を指定してください。"
    ].join("\n")
  );
}

function printResult(result: DbMigrateResult): void {
  const pending =
    result.pendingMigrations.length > 0
      ? result.pendingMigrations.map((migration) => `${migration.version}:${migration.name}`).join(", ")
      : "なし";
  const lines = [
    `db-migrate mode: ${result.mode}`,
    `database: ${result.databaseFileName}`,
    `pending migrations: ${pending}`,
    `backup path: ${result.backupPath}`,
    `reports dir: ${result.reportsDir}`
  ];
  if (result.mode === "apply" && result.comparison) {
    lines.push(`dangerous diffs: ${result.comparison.dangerous.length}`);
    lines.push(`warnings: ${result.comparison.warnings.length}`);
    lines.push(`before report: ${result.reportPaths.before}`);
    lines.push(`after report: ${result.reportPaths.after}`);
    lines.push(`comparison report: ${result.reportPaths.comparison}`);
  }
  console.log(lines.join("\n"));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
