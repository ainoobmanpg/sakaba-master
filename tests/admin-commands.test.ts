import { ChannelType } from "discord.js";
import { describe, expect, it } from "vitest";
import { openMemoryDatabase } from "../src/db/database.js";
import { CommandHandlers } from "../src/discord/handlers.js";
import { EconomyService } from "../src/services/economy-service.js";
import { RentalVoiceService } from "../src/services/rental-voice-service.js";
import { SettingsService } from "../src/services/settings-service.js";

describe("admin command input validation", () => {
  it("rejects empty admin-vc and admin-reward settings updates", async () => {
    const { handlers } = setup();

    await expectReply(
      handlers,
      interaction("admin-vc", "settings", {
        strings: { reason: "入力確認" }
      }),
      "変更項目を1つ以上指定してください。"
    );
    await expectReply(
      handlers,
      interaction("admin-reward", "set", {
        strings: { reason: "入力確認" }
      }),
      "変更項目を1つ以上指定してください。"
    );
  });

  it("sets and clears admin roles through role options", async () => {
    const { db, handlers } = setup();

    await expectReply(
      handlers,
      interaction("admin-config", "admin-roles", {
        strings: { reason: "権限設定" },
        roles: { role1: { id: "123456789012345678", guild: { id: "guild" } } }
      }),
      "管理者ロールを更新しました。"
    );
    expect(new SettingsService(db).getGuildSettings("guild").admin_role_ids_json).toBe("[\"123456789012345678\"]");

    await expectReply(
      handlers,
      interaction("admin-config", "admin-roles-clear", {
        strings: { reason: "権限解除" }
      }),
      "管理者ロールを空に戻しました。"
    );
    expect(new SettingsService(db).getGuildSettings("guild").admin_role_ids_json).toBe("[]");
  });

  it("rejects admin roles from another guild", async () => {
    const { handlers } = setup();

    await expectReply(
      handlers,
      interaction("admin-config", "admin-roles", {
        strings: { reason: "入力確認" },
        roles: { role1: { id: "123456789012345678", guild: { id: "other-guild" } } }
      }),
      "このサーバーのロールだけ指定できます。"
    );
  });

  it("accepts category channel options for rental VC settings", async () => {
    const { db, handlers } = setup();

    await expectReply(
      handlers,
      interaction("admin-vc", "settings", {
        strings: { reason: "カテゴリ設定" },
        channels: { category: { id: "123456789012345678", type: ChannelType.GuildCategory } }
      }),
      "レンタルVC設定を更新しました。"
    );

    expect(new SettingsService(db).getRentalVoiceSettings("guild").category_id).toBe("123456789012345678");
  });

  it("keeps the rental VC category when updating another setting", async () => {
    const { db, handlers } = setup();
    const settings = new SettingsService(db);
    settings.updateRentalVoiceSettings("guild", { category_id: "123456789012345678" });

    await expectReply(
      handlers,
      interaction("admin-vc", "settings", {
        strings: { reason: "価格更新" },
        integers: { price: 50 }
      }),
      "レンタルVC設定を更新しました。"
    );

    const updated = settings.getRentalVoiceSettings("guild");
    expect(updated.price_amount).toBe(50);
    expect(updated.category_id).toBe("123456789012345678");
  });

  it("shows a warning when the configured rental VC category cannot be fetched", async () => {
    const { db, handlers } = setup();
    new SettingsService(db).updateRentalVoiceSettings("guild", { category_id: "123456789012345678" });

    const show = interaction("admin-vc", "settings-show", {});
    await handlers.handle(show as never);

    expect(show.replyContent).toContain("作成カテゴリ: 123456789012345678");
    expect(show.replyContent).toContain("削除済みまたは権限不足");
  });

  it("clears the rental VC category through a Discord command", async () => {
    const { db, handlers } = setup();
    const settings = new SettingsService(db);
    settings.updateRentalVoiceSettings("guild", { category_id: "123456789012345678" });

    await expectReply(
      handlers,
      interaction("admin-vc", "settings-clear", {
        strings: { field: "category", reason: "カテゴリ解除" }
      }),
      "レンタルVC作成カテゴリを解除しました。"
    );

    expect(settings.getRentalVoiceSettings("guild").category_id).toBeNull();
    const audit = interaction("admin-history", "audit", { integers: { limit: 10 } });
    await handlers.handle(audit as never);
    expect(audit.replyContent).toContain("レンタルVC設定変更（admin_vc_settings）");
    expect(audit.replyContent).toContain("カテゴリID");
  });

  it("rejects unsupported rental VC setting clear targets", async () => {
    const { handlers } = setup();

    await expectReply(
      handlers,
      interaction("admin-vc", "settings-clear", {
        strings: { field: "price", reason: "入力確認" }
      }),
      "解除できるレンタルVC設定は category だけです。"
    );
  });

  it("updates and clears voice reward channel and role filters", async () => {
    const { db, handlers } = setup();
    const settings = new SettingsService(db);

    await expectReply(
      handlers,
      interaction("admin-reward", "set", {
        strings: { reason: "報酬対象調整" },
        channels: {
          "eligible-vc1": { id: "123456789012345678", type: ChannelType.GuildVoice, guildId: "guild" },
          "excluded-vc1": { id: "123456789012345679", type: ChannelType.GuildVoice, guildId: "guild" }
        },
        roles: {
          "eligible-role1": { id: "123456789012345680", guild: { id: "guild" } },
          "excluded-role1": { id: "123456789012345681", guild: { id: "guild" } }
        }
      }),
      "VC報酬設定を更新しました。"
    );

    expect(settings.getVoiceRewardSettings("guild")).toMatchObject({
      eligible_channel_ids_json: "[\"123456789012345678\"]",
      excluded_channel_ids_json: "[\"123456789012345679\"]",
      eligible_role_ids_json: "[\"123456789012345680\"]",
      excluded_role_ids_json: "[\"123456789012345681\"]"
    });

    await expectReply(
      handlers,
      interaction("admin-reward", "clear", {
        strings: { field: "eligible-vcs", reason: "対象VC解除" }
      }),
      "VC報酬の対象/除外設定を解除しました。"
    );
    expect(settings.getVoiceRewardSettings("guild").eligible_channel_ids_json).toBe("[]");
  });

  it("rejects invalid voice reward channel and role filter inputs", async () => {
    const { handlers } = setup();

    await expectReply(
      handlers,
      interaction("admin-reward", "set", {
        strings: { reason: "入力確認" },
        channels: { "eligible-vc1": { id: "123456789012345678", type: ChannelType.GuildText, guildId: "guild" } }
      }),
      "VC報酬の対象/除外にはボイスチャンネルだけ指定できます。"
    );

    await expectReply(
      handlers,
      interaction("admin-reward", "set", {
        strings: { reason: "入力確認" },
        roles: { "eligible-role1": { id: "123456789012345678", guild: { id: "other-guild" } } }
      }),
      "このサーバーのロールだけ指定できます。"
    );
  });

  it("extends rental VC for free through admin command", async () => {
    const { db, handlers } = setup();
    const economy = new EconomyService(db);
    const rentals = new RentalVoiceService(db);
    new SettingsService(db).updateRentalVoiceSettings("guild", {
      price_amount: 100,
      extension_price_amount: 50,
      extension_duration_minutes: 30
    });
    economy.adminAdjust({
      guildId: "guild",
      targetUserId: "alice",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 100,
      reason: "作成準備"
    });
    const rental = rentals.startCreationPayment("guild", "alice", "救済部屋");
    rentals.completeCreation(rental.id, "voice-1", new Date("2026-05-16T00:00:00.000Z"));
    expect(economy.getBalance("guild", "alice").wallet).toBe(0);

    await expectReply(
      handlers,
      interaction("admin-vc", "extend", {
        strings: { reason: "救済延長" },
        integers: { id: rental.id }
      }),
      "延長しました。期限: 2026-05-16T01:30:00.000Z"
    );

    expect(economy.getBalance("guild", "alice").wallet).toBe(0);
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM transactions WHERE type = 'rental_voice_extend'").get()
    ).toEqual({ count: 0 });
    const event = db.prepare("SELECT details_json FROM rental_voice_events WHERE type = 'extended' ORDER BY id DESC LIMIT 1").get() as {
      details_json: string;
    };
    expect(JSON.parse(event.details_json)).toMatchObject({ charged: false, price: 0, reason: "救済延長" });
  });

  it("accepts only sendable text channels for log output", async () => {
    const { db, handlers } = setup();

    await expectReply(
      handlers,
      interaction("admin-config", "log-channel", {
        strings: { reason: "ログ設定" },
        channels: { channel: sendableTextChannel("123456789012345678") }
      }),
      "ログチャンネルを更新しました。"
    );
    expect(new SettingsService(db).getGuildSettings("guild").log_channel_id).toBe("123456789012345678");

    await expectReply(
      handlers,
      interaction("admin-config", "log-channel", {
        strings: { reason: "VCは不可" },
        channels: { channel: { id: "123456789012345679", guildId: "guild", type: ChannelType.GuildVoice } }
      }),
      "ログチャンネルには送信可能なテキストチャンネルを指定してください。"
    );

    await expectReply(
      handlers,
      interaction("admin-config", "log-channel", {
        strings: { reason: "権限不足" },
        channels: { channel: sendableTextChannel("123456789012345680", false) }
      }),
      "Botがメッセージを送信できるチャンネルを指定してください。"
    );
  });

  it("keeps pay command successful when configured log channel cannot be fetched", async () => {
    const { db, handlers } = setup({
      client: {
        user: { id: "bot" },
        channels: {
          fetch: async () => {
            throw new Error("missing access");
          }
        }
      } as never
    });
    const settings = new SettingsService(db);
    settings.updateGuildSettings("guild", { log_channel_id: "123456789012345678" });
    new EconomyService(db).adminAdjust({
      guildId: "guild",
      targetUserId: "admin",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 100,
      reason: "送金準備"
    });

    const pay = interaction("pay", "", {
      integers: { amount: 25 },
      users: { user: { id: "alice", username: "alice" } }
    });
    await handlers.handle(pay as never);

    expect(pay.replyContent).toBe("alice へ 25 送金しました。");
    expect(new EconomyService(db).getBalance("guild", "admin").wallet).toBe(75);
  });

  it("notifies the payee by DM without rolling back when DM fails", async () => {
    const { db, handlers } = setup();
    const economy = new EconomyService(db);
    economy.adminAdjust({
      guildId: "guild",
      targetUserId: "admin",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 100,
      reason: "送金準備"
    });
    const payee = {
      id: "alice",
      username: "alice",
      send: async () => {
        throw new Error("DM closed");
      }
    };

    const pay = interaction("pay", "", {
      integers: { amount: 25 },
      users: { user: payee }
    });
    await handlers.handle(pay as never);

    expect(pay.replyContent).toBe("alice へ 25 送金しました。");
    expect(economy.getBalance("guild", "alice").wallet).toBe(25);
  });

  it("links admin audit rows to Discord log messages", async () => {
    const { db, handlers } = setup({
      client: {
        user: { id: "bot" },
        channels: {
          fetch: async () => sendableTextChannel("123456789012345678")
        }
      } as never
    });
    new SettingsService(db).updateGuildSettings("guild", { log_channel_id: "123456789012345678" });

    await expectReply(
      handlers,
      interaction("admin-config", "currency", {
        strings: { name: "コイン", reason: "表示変更" }
      }),
      "通貨名を更新しました。"
    );

    const audit = db.prepare("SELECT * FROM admin_audit_logs WHERE action = 'admin_config_currency'").get() as {
      discord_channel_id: string | null;
      discord_message_id: string | null;
    };
    expect(audit.discord_channel_id).toBe("123456789012345678");
    expect(audit.discord_message_id).toBe("message-123456789012345678");
  });

  it("records Discord log send failures in admin audit details", async () => {
    const { db, handlers } = setup({
      client: {
        user: { id: "bot" },
        channels: {
          fetch: async () => ({
            id: "123456789012345678",
            send: async () => {
              throw new Error("missing access");
            }
          })
        }
      } as never
    });
    new SettingsService(db).updateGuildSettings("guild", { log_channel_id: "123456789012345678" });

    await expectReply(
      handlers,
      interaction("admin-config", "currency", {
        strings: { name: "コイン", reason: "表示変更" }
      }),
      "通貨名を更新しました。"
    );

    const audit = db.prepare("SELECT * FROM admin_audit_logs WHERE action = 'admin_config_currency'").get() as {
      discord_channel_id: string | null;
      discord_message_id: string | null;
      details_json: string;
    };
    expect(audit.discord_channel_id).toBe("123456789012345678");
    expect(audit.discord_message_id).toBeNull();
    expect(JSON.parse(audit.details_json)).toMatchObject({ discordLog: { status: "failed" } });
  });

  it("records configured Discord log channel fetch failures as failures", async () => {
    const { db, handlers } = setup({
      client: {
        user: { id: "bot" },
        channels: {
          fetch: async () => {
            throw new Error("missing channel");
          }
        }
      } as never
    });
    new SettingsService(db).updateGuildSettings("guild", { log_channel_id: "123456789012345678" });

    await expectReply(
      handlers,
      interaction("admin-config", "currency", {
        strings: { name: "コイン", reason: "表示変更" }
      }),
      "通貨名を更新しました。"
    );

    const audit = db.prepare("SELECT * FROM admin_audit_logs WHERE action = 'admin_config_currency'").get() as {
      discord_channel_id: string | null;
      discord_message_id: string | null;
      details_json: string;
    };
    expect(audit.discord_channel_id).toBe("123456789012345678");
    expect(audit.discord_message_id).toBeNull();
    expect(JSON.parse(audit.details_json)).toMatchObject({ discordLog: { status: "failed", error: "missing channel" } });
  });

  it("formats transaction and audit histories with Japanese labels", async () => {
    const { db, handlers } = setup();
    const economy = new EconomyService(db);
    economy.adminAdjust({
      guildId: "guild",
      targetUserId: "alice",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 100,
      reason: "補填"
    });

    const transactions = interaction("admin-history", "transactions", {
      integers: { limit: 10 },
      users: { user: { id: "alice", username: "alice" } }
    });
    await handlers.handle(transactions as never);
    expect(transactions.replyContent).toContain("残高付与（admin_grant）");
    expect(transactions.replyContent).toContain("100ゴールド");
    expect(transactions.replyContent).toContain("方向: 入金");
    expect(transactions.replyContent).toContain("財布差分: +100");
    expect(transactions.replyContent).toContain("送金先: alice");

    const audit = interaction("admin-history", "audit", { integers: { limit: 10 } });
    await handlers.handle(audit as never);
    expect(audit.replyContent).toContain("残高付与（admin_grant）");
    expect(audit.replyContent).toContain("実行者: admin / 対象者: alice");
    expect(audit.replyContent).toContain("変更前:");
    expect(audit.replyContent).toContain("残高");
    expect(audit.replyContent).not.toContain("actor:");
    expect(audit.replyContent).not.toContain("before:");
  });

  it("formats rental VC list and detail with Japanese labels", async () => {
    const { db, handlers } = setup();
    const rentals = new RentalVoiceService(db);
    const rental = rentals.startCreationPayment("guild", "alice", "作業部屋");
    const activeRental = rentals.completeCreation(rental.id, "voice-1", new Date("2026-05-16T00:00:00.000Z"));
    rentals.markEmptySince(activeRental.id, new Date("2026-05-16T00:30:00.000Z"));

    const list = interaction("admin-vc", "list", {});
    await handlers.handle(list as never);
    expect(list.replyContent).toContain("所有者: alice");
    expect(list.replyContent).toContain("チャンネル: voice-1");
    expect(list.replyContent).toContain("状態: 利用中（active）");
    expect(list.replyContent).toContain("無人になった時刻:");
    expect(list.replyContent).not.toContain("owner:");
    expect(list.replyContent).not.toContain("emptySince");

    const show = interaction("admin-vc", "show", { integers: { id: rental.id } });
    await handlers.handle(show as never);
    expect(show.replyContent).toContain("状態: 利用中（active）");
    expect(show.replyContent).toContain("作成支払い方式: 作成時支払い（create_payment）");
  });
});

function setup(options: { client?: never } = {}) {
  const db = openMemoryDatabase();
  new SettingsService(db).bootstrapGuild({ guildId: "guild" });
  const client =
    options.client ??
    ({
      user: { id: "bot" },
      channels: { fetch: async () => null }
    } as never);
  return { db, handlers: new CommandHandlers(db, client, { adminAllowAll: true }) };
}

async function expectReply(handlers: CommandHandlers, commandInteraction: ReturnType<typeof interaction>, content: string) {
  await handlers.handle(commandInteraction as never);
  expect(commandInteraction.replyContent).toBe(content);
}

function interaction(
  commandName: string,
  subcommand: string,
  values: {
    strings?: Record<string, string>;
    integers?: Record<string, number>;
    channels?: Record<string, { id: string; type: ChannelType; guildId?: string; send?: unknown; permissionsFor?: unknown }>;
    users?: Record<string, { id: string; username: string; send?: (message: string) => Promise<unknown> }>;
    roles?: Record<string, { id: string; guild?: { id: string } }>;
  }
) {
  const commandInteraction = {
    commandName,
    guildId: "guild",
    user: { id: "admin", username: "admin" },
    member: { roles: [] },
    memberPermissions: { has: () => false },
    deferred: false,
    replied: false,
    replyContent: "",
    options: {
      getSubcommand: () => subcommand,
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
      getChannel: (name: string, required?: boolean) => {
        const value = values.channels?.[name] ?? null;
        if (required && value === null) throw new Error(`missing channel ${name}`);
        return value;
      },
      getRole: (name: string, required?: boolean) => {
        const value = values.roles?.[name] ?? null;
        if (required && value === null) throw new Error(`missing role ${name}`);
        return value;
      }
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

function sendableTextChannel(id: string, canSend = true) {
  return {
    id,
    guildId: "guild",
    type: ChannelType.GuildText,
    send: async () => ({ id: `message-${id}`, channelId: id }),
    permissionsFor: () => ({ has: () => canSend })
  };
}
