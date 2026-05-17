import "dotenv/config";

import Database from "better-sqlite3";
import { ChannelType, REST, Routes } from "discord.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { openMemoryDatabase, type SqliteDatabase } from "./db/database.js";
import { applicationCommands } from "./discord/commands.js";
import { CommandHandlers } from "./discord/handlers.js";
import type { MaintenanceRunResult } from "./discord/maintenance.js";
import { SettingsService } from "./services/settings-service.js";

type CheckStatus = "pass" | "fail" | "warn" | "skip";

interface CheckResult {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  evidence?: string;
}

interface SmokeReport {
  generatedAt: string;
  live: boolean;
  checks: CheckResult[];
}

interface CliOptions {
  live: boolean;
  jsonPath: string | null;
  htmlPath: string | null;
}

interface MockUser {
  id: string;
  username: string;
}

interface MockChannel {
  id: string;
  type?: ChannelType;
  send?: (content: string) => Promise<unknown>;
  delete?: () => Promise<unknown>;
  isDMBased?: () => boolean;
}

interface MockInteractionValues {
  strings?: Record<string, string>;
  integers?: Record<string, number>;
  users?: Record<string, MockUser>;
  channels?: Record<string, MockChannel>;
}

interface MockInteraction {
  commandName: string;
  guildId: string;
  guild: unknown;
  user: MockUser;
  member: { roles: string[] };
  memberPermissions: { has: () => boolean };
  deferred: boolean;
  replied: boolean;
  replyContent: string;
  replies: string[];
  followUps: string[];
  options: {
    getSubcommand: (required?: boolean) => string;
    getString: (name: string, required?: boolean) => string | null;
    getInteger: (name: string, required?: boolean) => number | null;
    getUser: (name: string, required?: boolean) => MockUser | null;
    getChannel: (name: string, required?: boolean) => MockChannel | null;
    getRole: (name: string, required?: boolean) => { id: string; guild?: { id: string } } | null;
  };
  reply: (message: { content: string; ephemeral?: boolean }) => Promise<void>;
  followUp: (message: { content: string; ephemeral?: boolean }) => Promise<void>;
  deferReply: (message: { ephemeral?: boolean }) => Promise<void>;
}

const expectedCommandNames = [
  "balance",
  "bank",
  "pay",
  "history",
  "vc-rent",
  "vc-extend",
  "vc-delete",
  "admin-balance",
  "admin-freeze",
  "admin-history",
  "admin-vc",
  "admin-reward",
  "admin-maintenance",
  "admin-config"
];

const statusRank: Record<CheckStatus, number> = {
  fail: 0,
  warn: 1,
  skip: 2,
  pass: 3
};

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const report: SmokeReport = {
    generatedAt: new Date().toISOString(),
    live: options.live,
    checks: []
  };

  report.checks.push(...checkCommandDefinitions());
  report.checks.push(...(await runLocalCommandScenario()));
  if (options.live) {
    report.checks.push(...(await runLiveChecks()));
  } else {
    report.checks.push({
      id: "LIVE-00",
      title: "実Discord読み取り確認",
      status: "skip",
      detail: "--live 未指定のため、実Discordの読み取り確認は行っていません。"
    });
  }

  printConsoleReport(report);
  if (options.jsonPath) {
    await writeReportFile(options.jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (options.htmlPath) {
    await writeReportFile(options.htmlPath, renderHtmlReport(report));
  }

  if (report.checks.some((check) => check.status === "fail")) {
    process.exitCode = 1;
  }
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    live: false,
    jsonPath: null,
    htmlPath: null
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") {
      continue;
    }
    if (arg === "--live") {
      options.live = true;
      continue;
    }
    if (arg === "--json") {
      options.jsonPath = args[index + 1] ?? null;
      index += 1;
      continue;
    }
    if (arg.startsWith("--json=")) {
      options.jsonPath = arg.slice("--json=".length);
      continue;
    }
    if (arg === "--html") {
      options.htmlPath = args[index + 1] ?? null;
      index += 1;
      continue;
    }
    if (arg.startsWith("--html=")) {
      options.htmlPath = arg.slice("--html=".length);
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

function printHelp(): void {
  console.log(
    [
      "使い方: pnpm smoke-test [--live] [--json report.json] [--html report.html]",
      "",
      "既定ではDiscordへ接続せず、コマンド定義とローカルのモックInteractionフローを検証します。",
      "--live を付けると DISCORD_TOKEN / CLIENT_ID / GUILD_ID を使い、実Discordの読み取り確認も行います。"
    ].join("\n")
  );
}

function checkCommandDefinitions(): CheckResult[] {
  const checks: CheckResult[] = [];
  const names = applicationCommands.map((command) => command.name);
  const missing = expectedCommandNames.filter((name) => !names.includes(name));
  const extra = names.filter((name) => !expectedCommandNames.includes(name));

  checks.push({
    id: "DEF-01",
    title: "コマンド数",
    status: names.length === expectedCommandNames.length ? "pass" : "fail",
    detail: `${names.length}件のコマンド定義を検出しました。`,
    evidence: names.join(", ")
  });

  checks.push({
    id: "DEF-02",
    title: "必須コマンド名",
    status: missing.length === 0 && extra.length === 0 ? "pass" : "fail",
    detail:
      missing.length === 0 && extra.length === 0
        ? "想定コマンド名がすべて定義されています。"
        : `不足: ${missing.join(", ") || "なし"} / 余分: ${extra.join(", ") || "なし"}`,
    evidence: names.join(", ")
  });

  const optionOrderingErrors: string[] = [];
  for (const command of applicationCommands) {
    collectRequiredOptionOrderingErrors(command.name, command.options ?? [], optionOrderingErrors);
  }

  checks.push({
    id: "DEF-03",
    title: "Discord登録ルール（必須項目の順番）",
    status: optionOrderingErrors.length === 0 ? "pass" : "fail",
    detail:
      optionOrderingErrors.length === 0
        ? "必須項目が任意項目より後ろに来ないことを確認しました。"
        : optionOrderingErrors.join("\n")
  });

  return checks;
}

function collectRequiredOptionOrderingErrors(
  pathName: string,
  options: Array<{ name: string; required?: boolean; options?: unknown[] }>,
  errors: string[]
): void {
  let sawOptional = false;
  for (const option of options) {
    if (option.required === false) sawOptional = true;
    if (option.required === true && sawOptional) {
      errors.push(`${pathName}: 必須項目 "${option.name}" が任意項目より後ろにあります。`);
    }
    collectRequiredOptionOrderingErrors(
      `${pathName} ${option.name}`,
      (option.options as Array<{ name: string; required?: boolean; options?: unknown[] }> | undefined) ?? [],
      errors
    );
  }
}

async function runLocalCommandScenario(): Promise<CheckResult[]> {
  const checks: CheckResult[] = [];
  const guildId = "smoke-guild";
  const admin: MockUser = { id: "100000000000000001", username: "admin" };
  const member: MockUser = { id: "100000000000000002", username: "member" };
  const logChannelId = "200000000000000001";
  const categoryId = "200000000000000002";
  const channels = new Map<string, MockChannel>();
  const sentLogs: string[] = [];

  channels.set(logChannelId, {
    id: logChannelId,
    type: ChannelType.GuildText,
    send: async (content) => {
      sentLogs.push(content);
    }
  });
  channels.set(categoryId, {
    id: categoryId,
    type: ChannelType.GuildCategory
  });

  const fakeGuild = {
    id: guildId,
    channels: {
      create: async (input: { name: string; type: ChannelType; parent?: string }) => {
        const channel: MockChannel = {
          id: `30000000000000000${channels.size}`,
          type: input.type,
          delete: async () => {
            channels.delete(channel.id);
          },
          isDMBased: () => false
        };
        channels.set(channel.id, channel);
        return channel;
      }
    }
  };
  const fakeClient = {
    user: { id: "900000000000000001" },
    channels: {
      fetch: async (channelId: string) => channels.get(channelId) ?? null
    }
  };

  const db = openMemoryDatabase();
  new SettingsService(db).bootstrapGuild({ guildId, logChannelId });
  const handlers = new CommandHandlers(db, fakeClient as never, {
    adminAllowAll: true,
    maintenance: {
      runOnce: async (): Promise<MaintenanceRunResult> => ({
        expiredRentals: 0,
        emptyRentals: 0,
        voiceRewardSessions: 0
      })
    }
  });

  await step(checks, "FLOW-01", "設定表示", async () => {
    const result = await runMockCommand(handlers, mockInteraction("admin-config", "show", {}, { guildId, user: admin, guild: fakeGuild }));
    assertIncludes(result.replyContent, "一時管理モード: 有効");
    return result.replyContent;
  });

  await step(checks, "FLOW-02", "ログチャンネル設定", async () => {
    const result = await runMockCommand(
      handlers,
      mockInteraction(
        "admin-config",
        "log-channel",
        {
          strings: { reason: "smoke test log channel" },
          channels: { channel: channels.get(logChannelId) as MockChannel }
        },
        { guildId, user: admin, guild: fakeGuild }
      )
    );
    assertEquals(result.replyContent, "ログチャンネルを更新しました。");
    return result.replyContent;
  });

  await step(checks, "FLOW-03", "レンタルVC設定", async () => {
    const result = await runMockCommand(
      handlers,
      mockInteraction(
        "admin-vc",
        "settings",
        {
          strings: { reason: "smoke test rental settings" },
          integers: { price: 10, duration: 30, "extend-price": 5, "extend-duration": 15, "empty-delete": 5 },
          channels: { category: channels.get(categoryId) as MockChannel }
        },
        { guildId, user: admin, guild: fakeGuild }
      )
    );
    assertEquals(result.replyContent, "レンタルVC設定を更新しました。");
    return result.replyContent;
  });

  await step(checks, "FLOW-04", "財布付与と残高確認", async () => {
    await runMockCommand(
      handlers,
      mockInteraction(
        "admin-balance",
        "grant",
        {
          strings: { account: "wallet", reason: "smoke test grant" },
          integers: { amount: 1000 },
          users: { user: admin }
        },
        { guildId, user: admin, guild: fakeGuild }
      )
    );
    const balance = await runMockCommand(handlers, mockInteraction("balance", null, {}, { guildId, user: admin, guild: fakeGuild }));
    assertIncludes(balance.replyContent, "財布: 1000");
    return balance.replyContent;
  });

  await step(checks, "FLOW-05", "銀行預入と引出", async () => {
    await runMockCommand(
      handlers,
      mockInteraction("bank", "deposit", { integers: { amount: 200 } }, { guildId, user: admin, guild: fakeGuild })
    );
    await runMockCommand(
      handlers,
      mockInteraction("bank", "withdraw", { integers: { amount: 50 } }, { guildId, user: admin, guild: fakeGuild })
    );
    const balance = await runMockCommand(handlers, mockInteraction("balance", null, {}, { guildId, user: admin, guild: fakeGuild }));
    assertIncludes(balance.replyContent, "財布: 850 / 銀行: 150");
    return balance.replyContent;
  });

  await step(checks, "FLOW-06", "送金とログ送信", async () => {
    const result = await runMockCommand(
      handlers,
      mockInteraction(
        "pay",
        null,
        {
          strings: { reason: "smoke test pay" },
          integers: { amount: 100 },
          users: { user: member }
        },
        { guildId, user: admin, guild: fakeGuild }
      )
    );
    assertIncludes(result.replyContent, "member へ 100 送金しました。");
    assertTrue(sentLogs.length > 0, "ログチャンネル送信が記録されていません。");
    return `${result.replyContent} / logs: ${sentLogs.length}`;
  });

  await step(checks, "FLOW-07", "自己送金拒否", async () => {
    const result = await runMockCommand(
      handlers,
      mockInteraction(
        "pay",
        null,
        {
          strings: { reason: "smoke test self pay" },
          integers: { amount: 1 },
          users: { user: admin }
        },
        { guildId, user: admin, guild: fakeGuild }
      )
    );
    assertEquals(result.replyContent, "自分自身には送金できません。");
    return result.replyContent;
  });

  await step(checks, "FLOW-08", "凍結と解除", async () => {
    await runMockCommand(
      handlers,
      mockInteraction(
        "admin-freeze",
        "freeze",
        {
          strings: { target: "wallet", reason: "smoke test freeze" },
          users: { user: member }
        },
        { guildId, user: admin, guild: fakeGuild }
      )
    );
    const status = await runMockCommand(
      handlers,
      mockInteraction("admin-freeze", "status", { users: { user: member } }, { guildId, user: admin, guild: fakeGuild })
    );
    assertIncludes(status.replyContent, "財布: 凍結中");
    await runMockCommand(
      handlers,
      mockInteraction(
        "admin-freeze",
        "unfreeze",
        {
          strings: { target: "wallet", reason: "smoke test unfreeze" },
          users: { user: member }
        },
        { guildId, user: admin, guild: fakeGuild }
      )
    );
    return status.replyContent;
  });

  let rentalId = 0;
  await step(checks, "FLOW-09", "レンタルVC作成と延長", async () => {
    const created = await runMockCommand(
      handlers,
      mockInteraction("vc-rent", null, { strings: { name: "smoke-test-vc" } }, { guildId, user: admin, guild: fakeGuild })
    );
    const match = created.replyContent.match(/VC番号: #(?<id>\d+)/);
    if (!match?.groups?.id) {
      throw new Error(`レンタルVC IDを取得できません: ${created.replyContent}`);
    }
    rentalId = Number(match.groups.id);
    const extended = await runMockCommand(
      handlers,
      mockInteraction("vc-extend", null, { integers: { id: rentalId } }, { guildId, user: admin, guild: fakeGuild })
    );
    assertIncludes(extended.replyContent, "延長しました。");
    return `${created.replyContent} / ${extended.replyContent}`;
  });

  await step(checks, "FLOW-10", "レンタルVC削除", async () => {
    const result = await runMockCommand(
      handlers,
      mockInteraction("vc-delete", null, { integers: { id: rentalId } }, { guildId, user: admin, guild: fakeGuild })
    );
    assertEquals(result.replyContent, "レンタルVCを削除扱いにしました。");
    return result.replyContent;
  });

  await step(checks, "FLOW-11", "履歴と監査ログ", async () => {
    const transactions = await runMockCommand(
      handlers,
      mockInteraction(
        "admin-history",
        "transactions",
        { integers: { limit: 10 }, users: { user: admin } },
        { guildId, user: admin, guild: fakeGuild }
      )
    );
    const audit = await runMockCommand(
      handlers,
      mockInteraction("admin-history", "audit", { integers: { limit: 10 } }, { guildId, user: admin, guild: fakeGuild })
    );
    assertIncludes(transactions.replyContent, "残高付与（admin_grant）");
    assertIncludes(audit.replyContent, "ログチャンネル設定（admin_config_log_channel）");
    return "取引履歴と監査ログを取得できました。";
  });

  await step(checks, "FLOW-12", "DB不変条件", async () => {
    const transactionCount = countRows(db, "transactions");
    const auditCount = countRows(db, "admin_audit_logs");
    const rental = db.prepare("SELECT status FROM rental_voice_channels WHERE id = ?").get(rentalId) as { status: string } | undefined;
    assertTrue(transactionCount >= 6, `取引履歴の記録数が少なすぎます: ${transactionCount}`);
    assertTrue(auditCount >= 5, `管理者操作ログの記録数が少なすぎます: ${auditCount}`);
    assertEquals(rental?.status ?? "", "owner_deleted");
    return `取引履歴=${transactionCount}, 管理者操作ログ=${auditCount}, レンタルVC状態=所有者による削除（${rental?.status}）`;
  });

  db.close();
  return checks;
}

async function runMockCommand(handlers: CommandHandlers, interaction: MockInteraction): Promise<MockInteraction> {
  await handlers.handle(interaction as never);
  return interaction;
}

function mockInteraction(
  commandName: string,
  subcommand: string | null,
  values: MockInteractionValues,
  context: { guildId: string; user: MockUser; guild: unknown }
): MockInteraction {
  const interaction: MockInteraction = {
    commandName,
    guildId: context.guildId,
    guild: context.guild,
    user: context.user,
    member: { roles: [] },
    memberPermissions: { has: () => false },
    deferred: false,
    replied: false,
    replyContent: "",
    replies: [],
    followUps: [],
    options: {
      getSubcommand: (required = true) => {
        if (required && !subcommand) throw new Error(`missing subcommand for ${commandName}`);
        return subcommand ?? "";
      },
      getString: (name, required = false) => {
        const value = values.strings?.[name] ?? null;
        if (required && value === null) throw new Error(`missing string option ${name}`);
        return value;
      },
      getInteger: (name, required = false) => {
        const value = values.integers?.[name] ?? null;
        if (required && value === null) throw new Error(`missing integer option ${name}`);
        return value;
      },
      getUser: (name, required = false) => {
        const value = values.users?.[name] ?? null;
        if (required && value === null) throw new Error(`missing user option ${name}`);
        return value;
      },
      getChannel: (name, required = false) => {
        const value = values.channels?.[name] ?? null;
        if (required && value === null) throw new Error(`missing channel option ${name}`);
        return value;
      },
      getRole: (_name, required = false) => {
        if (required) throw new Error("missing role option");
        return null;
      }
    },
    reply: async (message) => {
      interaction.replied = true;
      interaction.replyContent = message.content;
      interaction.replies.push(message.content);
    },
    followUp: async (message) => {
      interaction.replyContent = message.content;
      interaction.followUps.push(message.content);
    },
    deferReply: async () => {
      interaction.deferred = true;
    }
  };
  return interaction;
}

async function runLiveChecks(): Promise<CheckResult[]> {
  const checks: CheckResult[] = [];
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.CLIENT_ID;
  const guildId = process.env.GUILD_ID;
  const databasePath = process.env.DATABASE_PATH;

  if (!token || !clientId || !guildId) {
    return [
      {
        id: "LIVE-01",
        title: "実Discord確認の設定",
        status: "fail",
        detail: "DISCORD_TOKEN、CLIENT_ID、GUILD_ID が揃っていないため、実Discordの読み取り確認を実行できません。"
      }
    ];
  }

  const rest = new REST({ version: "10" }).setToken(token);

  await step(checks, "LIVE-01", "Botユーザー取得", async () => {
    const user = (await rest.get(Routes.user())) as { id: string; username?: string };
    assertTrue(Boolean(user.id), "BotユーザーIDを取得できません。");
    return `BotユーザーID=${user.id}, 表示名=${user.username ?? "不明"}`;
  });

  await step(checks, "LIVE-02", "対象サーバー取得", async () => {
    const guild = (await rest.get(Routes.guild(guildId))) as { id: string; name?: string };
    assertEquals(guild.id, guildId);
    return `サーバー=${guild.name ?? guild.id}`;
  });

  await step(checks, "LIVE-03", "Botのサーバー参加", async () => {
    const user = (await rest.get(Routes.user())) as { id: string };
    const member = (await rest.get(Routes.guildMember(guildId, user.id))) as { user?: { id: string }; roles?: string[] };
    assertEquals(member.user?.id ?? user.id, user.id);
    return `ロール=${member.roles?.join(",") || "なし"}`;
  });

  await step(checks, "LIVE-04", "登録済みスラッシュコマンド", async () => {
    const commands = (await rest.get(Routes.applicationGuildCommands(clientId, guildId))) as Array<{ name: string }>;
    const registeredNames = commands.map((command) => command.name).sort();
    const expectedNames = [...expectedCommandNames].sort();
    const missing = expectedNames.filter((name) => !registeredNames.includes(name));
    const extra = registeredNames.filter((name) => !expectedNames.includes(name));
    assertTrue(missing.length === 0 && extra.length === 0, `不足: ${missing.join(",") || "なし"} / 余分: ${extra.join(",") || "なし"}`);
    return registeredNames.join(", ");
  });

  await step(checks, "LIVE-05", "DB読み取り確認（SQLite）", async () => {
    if (!databasePath) {
      throw new Error("DATABASE_PATH が設定されていません。");
    }
    const db = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      const guildSettings = db.prepare("SELECT guild_id, currency_name, log_channel_id FROM guild_settings WHERE guild_id = ?").get(guildId) as
        | { guild_id: string; currency_name: string; log_channel_id: string | null }
        | undefined;
      assertTrue(Boolean(guildSettings), "guild_settings に対象ギルド行がありません。");
      return `通貨名=${guildSettings?.currency_name}, ログチャンネルID=${guildSettings?.log_channel_id ?? "未設定"}`;
    } finally {
      db.close();
    }
  });

  await step(checks, "LIVE-06", "ログチャンネル取得", async () => {
    const logChannelId = await findLogChannelId(databasePath, guildId);
    if (!logChannelId) {
      return warn("ログチャンネルが未設定です。自動確認は継続しますが、公開ログの実送信確認はできません。");
    }
    const channel = (await rest.get(Routes.channel(logChannelId))) as { id: string; type: number; name?: string };
    assertEquals(channel.id, logChannelId);
    return `チャンネル=${channel.name ?? channel.id}, 種類=${channel.type}`;
  });

  return checks;
}

async function findLogChannelId(databasePath: string | undefined, guildId: string): Promise<string | null> {
  if (!databasePath) return process.env.LOG_CHANNEL_ID ?? null;
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare("SELECT log_channel_id FROM guild_settings WHERE guild_id = ?").get(guildId) as
      | { log_channel_id: string | null }
      | undefined;
    return row?.log_channel_id ?? process.env.LOG_CHANNEL_ID ?? null;
  } finally {
    db.close();
  }
}

async function step(checks: CheckResult[], id: string, title: string, run: () => Promise<string | CheckResult>): Promise<void> {
  try {
    const result = await run();
    if (typeof result === "string") {
      checks.push({ id, title, status: "pass", detail: "OK", evidence: result });
      return;
    }
    checks.push({ ...result, id, title });
  } catch (error) {
    checks.push({
      id,
      title,
      status: "fail",
      detail: error instanceof Error ? error.message : String(error)
    });
  }
}

function warn(detail: string): CheckResult {
  return {
    id: "",
    title: "",
    status: "warn",
    detail
  };
}

function countRows(db: SqliteDatabase, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
  return row.count;
}

function assertIncludes(value: string, expected: string): void {
  if (!value.includes(expected)) {
    throw new Error(`期待する文字列がありません: ${expected} / actual=${value}`);
  }
}

function assertEquals(actual: string | number | null | undefined, expected: string | number): void {
  if (actual !== expected) {
    throw new Error(`値が一致しません: expected=${expected}, actual=${actual ?? "null"}`);
  }
}

function assertTrue(value: boolean, message: string): void {
  if (!value) throw new Error(message);
}

function printConsoleReport(report: SmokeReport): void {
  console.log(`酒場のマスター 自動確認 (${report.generatedAt})`);
  console.log(`実Discord読み取り確認: ${report.live ? "あり" : "なし"}`);
  for (const check of [...report.checks].sort((a, b) => a.id.localeCompare(b.id))) {
    console.log(`${statusLabel(check.status)} ${check.id} ${check.title} - ${check.detail}`);
    if (check.evidence) {
      console.log(`  ${check.evidence.replace(/\n/g, "\n  ")}`);
    }
  }
  const summary = summarize(report.checks);
  console.log(
    `集計: 成功=${summary.pass}, 注意=${summary.warn}, 未実施=${summary.skip}, 失敗=${summary.fail}, 合計=${report.checks.length}`
  );
}

function statusLabel(status: CheckStatus): string {
  return {
    pass: "成功",
    fail: "失敗",
    warn: "注意",
    skip: "未実施"
  }[status];
}

function summarize(checks: CheckResult[]): Record<CheckStatus, number> {
  return checks.reduce<Record<CheckStatus, number>>(
    (summary, check) => {
      summary[check.status] += 1;
      return summary;
    },
    { pass: 0, fail: 0, warn: 0, skip: 0 }
  );
}

async function writeReportFile(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
  console.log(`レポートを書き出しました: ${filePath}`);
}

function renderHtmlReport(report: SmokeReport): string {
  const summary = summarize(report.checks);
  const rows = [...report.checks]
    .sort((a, b) => statusRank[a.status] - statusRank[b.status] || a.id.localeCompare(b.id))
    .map(
      (check) => `<tr class="${escapeHtml(check.status)}">
        <td>${escapeHtml(statusLabel(check.status))}</td>
        <td>${escapeHtml(check.id)}</td>
        <td>${escapeHtml(check.title)}</td>
        <td>${escapeHtml(check.detail)}</td>
        <td><pre>${escapeHtml(check.evidence ?? "")}</pre></td>
      </tr>`
    )
    .join("\n");

  return `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>酒場のマスター 自動確認レポート</title>
    <style>
      body { font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; color: #24272c; }
      h1 { margin-bottom: 4px; }
      .meta { color: #667085; margin-bottom: 20px; }
      .summary { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 18px; }
      .summary span { border: 1px solid #d0d5dd; border-radius: 6px; padding: 6px 10px; background: #f8fafc; }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      th, td { border: 1px solid #d0d5dd; padding: 8px; vertical-align: top; text-align: left; }
      th { background: #eef2f6; }
      tr.pass td:first-child { color: #166534; font-weight: 700; }
      tr.warn td:first-child { color: #8a4b00; font-weight: 700; }
      tr.skip td:first-child { color: #475467; font-weight: 700; }
      tr.fail td:first-child { color: #9a291e; font-weight: 700; }
      pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; font-family: "SFMono-Regular", Consolas, monospace; }
    </style>
  </head>
  <body>
    <h1>酒場のマスター 自動確認レポート</h1>
    <div class="meta">作成日時=${escapeHtml(report.generatedAt)} / 実Discord読み取り確認=${report.live ? "あり" : "なし"}</div>
    <div class="summary">
      <span>成功: ${summary.pass}</span>
      <span>失敗: ${summary.fail}</span>
      <span>注意: ${summary.warn}</span>
      <span>未実施: ${summary.skip}</span>
      <span>合計: ${report.checks.length}</span>
    </div>
    <table>
      <thead>
        <tr><th style="width: 80px">結果</th><th style="width: 90px">確認ID</th><th>確認項目</th><th>内容</th><th>確認できたこと</th></tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </body>
</html>
`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

await main();
