import { describe, expect, it } from "vitest";
import { openMemoryDatabase } from "../src/db/database.js";
import { CommandHandlers } from "../src/discord/handlers.js";
import { EconomyService } from "../src/services/economy-service.js";
import { RentalVoiceService } from "../src/services/rental-voice-service.js";
import { SettingsService } from "../src/services/settings-service.js";

interface TestUser {
  id: string;
  username: string;
}

describe("discord output copy", () => {
  it("shows admin config labels without raw env-style headings", async () => {
    const { handlers } = setup();
    const result = await run(handlers, interaction("admin-config", "show", {}));

    expect(result.replyContent).toContain("アプリ名: 酒場のマスター");
    expect(result.replyContent).toContain("表示名: 酒場のマスター");
    expect(result.replyContent).toContain("一時管理モード: 有効");
    expect(result.replyContent).not.toContain("APP:");
    expect(result.replyContent).not.toContain("BOT:");
    expect(result.replyContent).not.toContain("ADMIN_ALLOW_ALL:");
  });

  it("shows transaction and audit logs with Japanese labels and internal codes", async () => {
    const { handlers } = setup();
    const target: TestUser = { id: "alice", username: "alice" };

    await run(
      handlers,
      interaction("admin-balance", "grant", {
        strings: { account: "wallet", reason: "表示確認" },
        integers: { amount: 100 },
        users: { user: target }
      })
    );

    const transactions = await run(
      handlers,
      interaction("admin-history", "transactions", {
        integers: { limit: 10 },
        users: { user: target }
      })
    );
    const audit = await run(handlers, interaction("admin-history", "audit", { integers: { limit: 10 } }));

    expect(transactions.replyContent).toContain("取引番号 #");
    expect(transactions.replyContent).toContain("残高付与（admin_grant）");
    expect(transactions.replyContent).toContain("財布差分:");
    expect(transactions.replyContent).toContain("実行元:");
    expect(audit.replyContent).toContain("操作番号 #");
    expect(audit.replyContent).toContain("残高付与（admin_grant）");
    expect(audit.replyContent).toContain("実行者:");
    expect(audit.replyContent).toContain("対象者:");
    expect(audit.replyContent).toContain("変更前:");
    expect(audit.replyContent).toContain("変更後:");
    expect(audit.replyContent).not.toContain("actor:");
    expect(audit.replyContent).not.toContain("before:");
    expect(audit.replyContent).not.toContain("after:");
  });

  it("shows rental VC list and detail without raw owner/status/emptySince labels", async () => {
    const { db, handlers } = setup();
    const rentals = new RentalVoiceService(db);
    const rental = rentals.startCreationPayment("guild", "alice", "作業部屋");
    rentals.completeCreation(rental.id, "channel-1", new Date("2026-05-13T00:00:00.000Z"));

    const list = await run(handlers, interaction("admin-vc", "list", {}));
    const detail = await run(handlers, interaction("admin-vc", "show", { integers: { id: rental.id } }));

    expect(list.replyContent).toContain("VC番号 #");
    expect(list.replyContent).toContain("所有者: alice");
    expect(list.replyContent).toContain("状態: 利用中（active）");
    expect(list.replyContent).toContain("無人になった時刻: なし");
    expect(list.replyContent).not.toContain("owner:");
    expect(list.replyContent).not.toContain("status:");
    expect(list.replyContent).not.toContain("emptySince:");

    expect(detail.replyContent).toContain(`VC番号: #${rental.id}`);
    expect(detail.replyContent).toContain("状態: 利用中（active）");
    expect(detail.replyContent).toContain("作成支払い方式: 作成時支払い（create_payment）");
    expect(detail.replyContent).toContain("作成取引番号: #");
    expect(detail.replyContent).not.toContain("ステータス:");
  });
});

function setup() {
  const db = openMemoryDatabase();
  new SettingsService(db).bootstrapGuild({ guildId: "guild" });
  new EconomyService(db).adminAdjust({
    guildId: "guild",
    targetUserId: "alice",
    actorUserId: "admin",
    account: "wallet",
    mode: "grant",
    amount: 100,
    reason: "テスト準備"
  });
  const client = { channels: { fetch: async () => null } } as never;
  return { db, handlers: new CommandHandlers(db, client, { adminAllowAll: true }) };
}

async function run(handlers: CommandHandlers, commandInteraction: ReturnType<typeof interaction>) {
  await handlers.handle(commandInteraction as never);
  return commandInteraction;
}

function interaction(
  commandName: string,
  subcommand: string | null,
  values: {
    strings?: Record<string, string>;
    integers?: Record<string, number>;
    users?: Record<string, TestUser>;
  }
) {
  const commandInteraction = {
    commandName,
    guildId: "guild",
    guild: null,
    user: { id: "admin", username: "admin" },
    member: { roles: [] },
    memberPermissions: { has: () => false },
    deferred: false,
    replied: false,
    replyContent: "",
    options: {
      getSubcommand: (required = true) => {
        if (required && !subcommand) throw new Error(`missing subcommand ${commandName}`);
        return subcommand ?? "";
      },
      getString: (name: string, required?: boolean) => {
        const value = values.strings?.[name] ?? null;
        if (required && value === null) throw new Error(`missing string ${name}`);
        return value;
      },
      getInteger: (name: string, required?: boolean) => {
        const value = values.integers?.[name] ?? null;
        if (required && value === null) throw new Error(`missing integer ${name}`);
        return value;
      },
      getUser: (name: string, required?: boolean) => {
        const value = values.users?.[name] ?? null;
        if (required && value === null) throw new Error(`missing user ${name}`);
        return value;
      },
      getChannel: () => null,
      getRole: () => null
    },
    reply: async (message: { content: string }) => {
      commandInteraction.replied = true;
      commandInteraction.replyContent = message.content;
    },
    followUp: async (message: { content: string }) => {
      commandInteraction.replyContent = message.content;
    }
  };
  return commandInteraction;
}
