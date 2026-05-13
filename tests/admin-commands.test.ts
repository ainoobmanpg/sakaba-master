import { ChannelType } from "discord.js";
import { describe, expect, it } from "vitest";
import { openMemoryDatabase } from "../src/db/database.js";
import { CommandHandlers } from "../src/discord/handlers.js";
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

  it("rejects invalid admin role IDs", async () => {
    const { handlers } = setup();

    await expectReply(
      handlers,
      interaction("admin-config", "admin-roles", {
        strings: { roles: "not-a-role", reason: "入力確認" }
      }),
      "管理者ロールIDは17から20桁のSnowflake IDをカンマ区切りで指定してください。"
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
});

function setup() {
  const db = openMemoryDatabase();
  new SettingsService(db).bootstrapGuild({ guildId: "guild" });
  const client = { channels: { fetch: async () => null } } as never;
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
    channels?: Record<string, { id: string; type: ChannelType }>;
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
      getChannel: (name: string, required?: boolean) => {
        const value = values.channels?.[name] ?? null;
        if (required && value === null) throw new Error(`missing channel ${name}`);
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
