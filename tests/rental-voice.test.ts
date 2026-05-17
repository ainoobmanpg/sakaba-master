import { describe, expect, it } from "vitest";
import type { Client } from "discord.js";
import { ChannelType, PermissionFlagsBits } from "discord.js";
import { openMemoryDatabase } from "../src/db/database.js";
import { CommandHandlers } from "../src/discord/handlers.js";
import { MaintenanceTasks } from "../src/discord/maintenance.js";
import { VoiceStateRewardTracker } from "../src/discord/voice-state-rewards.js";
import { EconomyService } from "../src/services/economy-service.js";
import { RentalVoiceService } from "../src/services/rental-voice-service.js";
import { SettingsService } from "../src/services/settings-service.js";

function setup() {
  const db = openMemoryDatabase();
  new SettingsService(db).bootstrapGuild({ guildId: "guild" });
  db.prepare(
    "UPDATE rental_voice_settings SET price_amount = 100, duration_minutes = 60, extension_price_amount = 50, extension_duration_minutes = 30 WHERE guild_id = ?"
  ).run("guild");
  const economy = new EconomyService(db);
  economy.adminAdjust({
    guildId: "guild",
    targetUserId: "alice",
    actorUserId: "admin",
    account: "wallet",
    mode: "grant",
    amount: 500,
    reason: "初期付与"
  });
  return { db, economy, rentals: new RentalVoiceService(db) };
}

describe("rental voice service", () => {
  it("charges on creation, activates with expiry, extends, and records deletion events", () => {
    const { db, economy, rentals } = setup();
    const rental = rentals.startCreationPayment("guild", "alice", "作業部屋");
    const active = rentals.completeCreation(rental.id, "channel-1", new Date("2026-05-13T00:00:00.000Z"));

    expect(active.status).toBe("active");
    expect(active.expires_at).toBe("2026-05-13T01:00:00.000Z");
    expect(economy.getBalance("guild", "alice").wallet).toBe(400);

    const extended = rentals.extend(rental.id, "alice");
    expect(new Date(extended.expires_at as string).getTime()).toBe(new Date("2026-05-13T01:30:00.000Z").getTime());
    expect(economy.getBalance("guild", "alice").wallet).toBe(350);

    rentals.markDeleted(rental.id, "alice", "owner_deleted");
    expect(rentals.getRental(rental.id).status).toBe("owner_deleted");
    expect(db.prepare("SELECT COUNT(*) AS count FROM rental_voice_events").get()).toEqual({ count: 4 });
  });

  it("creates refund transaction when channel creation fails after payment", () => {
    const { db, economy, rentals } = setup();
    const rental = rentals.startCreationPayment("guild", "alice", "失敗部屋");
    expect(economy.getBalance("guild", "alice").wallet).toBe(400);

    rentals.failCreationAndRefund(rental.id, "bot", "Discordチャンネル作成失敗");

    expect(economy.getBalance("guild", "alice").wallet).toBe(500);
    expect(rentals.getRental(rental.id).status).toBe("channel_create_failed");
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM transactions WHERE type = 'refund' AND related_entity_id = ?").get(String(rental.id))
    ).toEqual({ count: 1 });
    expect(() => rentals.failCreationAndRefund(rental.id, "bot", "二重返金")).toThrow("返金できる状態ではありません。");
    expect(economy.getBalance("guild", "alice").wallet).toBe(500);
  });

  it("records owner changes and system expiry or empty deletion", () => {
    const { db, rentals } = setup();
    const rental = rentals.startCreationPayment("guild", "alice", "管理部屋");
    rentals.completeCreation(rental.id, "channel-1", new Date("2026-05-13T00:00:00.000Z"));

    rentals.changeOwner(rental.id, "admin", "bob", "引き継ぎ");
    expect(rentals.getRental(rental.id).owner_user_id).toBe("bob");
    expect(db.prepare("SELECT COUNT(*) AS count FROM admin_audit_logs WHERE action = 'admin_vc_owner_change'").get()).toEqual({
      count: 1
    });

    expect(rentals.deleteExpired(new Date("2026-05-13T02:00:00.000Z"))).toBe(1);
    expect(rentals.getRental(rental.id).status).toBe("expired");

    new EconomyService(db).adminAdjust({
      guildId: "guild",
      targetUserId: "bob",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 100,
      reason: "次のVC作成"
    });
    const second = rentals.startCreationPayment("guild", "bob", "無人部屋");
    rentals.completeCreation(second.id, "channel-2", new Date("2026-05-13T00:00:00.000Z"));
    rentals.markEmptySince(second.id, new Date("2026-05-13T00:05:00.000Z"));
    expect(rentals.deleteEmpty(new Date("2026-05-13T00:36:00.000Z"))).toBe(1);
    expect(rentals.getRental(second.id).status).toBe("empty_deleted");
  });

  it("rejects extension by non-owner unless admin override is explicit", () => {
    const { rentals } = setup();
    const rental = rentals.startCreationPayment("guild", "alice", "作業部屋");
    rentals.completeCreation(rental.id, "channel-1", new Date("2026-05-13T00:00:00.000Z"));

    expect(() => rentals.extend(rental.id, "bob")).toThrow("自分のレンタルVCだけ延長できます。");
    expect(() => rentals.extend(rental.id, "admin", { allowAdmin: true })).not.toThrow();
  });

  it("lists rental voice channels across active and deleted states", () => {
    const { rentals } = setup();
    const active = rentals.startCreationPayment("guild", "alice", "作業部屋");
    rentals.completeCreation(active.id, "channel-1", new Date("2026-05-13T00:00:00.000Z"));
    const deleted = rentals.startCreationPayment("guild", "alice", "削除予定");
    rentals.completeCreation(deleted.id, "channel-2", new Date("2026-05-13T00:00:00.000Z"));
    rentals.markDeleted(deleted.id, "alice", "owner_deleted");

    expect(rentals.listRentals("guild").map((row) => row.status)).toEqual(["owner_deleted", "active"]);
    expect(rentals.getRentalForGuild("guild", active.id)).toMatchObject({ id: active.id, status: "active" });
    expect(() => rentals.getRentalForGuild("other-guild", active.id)).toThrow("レンタルVCが見つかりません。");
  });

  it("returns maintenance run counts for expired, empty, and voice reward checkpoint targets", async () => {
    const { db, rentals } = setup();
    const expired = rentals.startCreationPayment("guild", "alice", "期限切れ");
    rentals.completeCreation(expired.id, "channel-expired", new Date("2026-05-12T23:00:00.000Z"));
    const empty = rentals.startCreationPayment("guild", "alice", "無人");
    rentals.completeCreation(empty.id, "channel-empty", new Date("2026-05-13T00:00:00.000Z"));
    rentals.markEmptySince(empty.id, new Date("2026-05-13T00:05:00.000Z"));

    const client = {
      guilds: { fetch: async () => ({ id: "guild" }) },
      channels: {
        fetch: async () => ({
          isDMBased: () => false,
          delete: async () => undefined
        })
      }
    } as unknown as Client;
    const voiceRewards = {
      processGuild: async () => 2
    } as unknown as VoiceStateRewardTracker;
    const maintenance = new MaintenanceTasks(db, client, voiceRewards, "guild");

    await expect(maintenance.runOnce(new Date("2026-05-13T00:36:00.000Z"))).resolves.toEqual({
      expiredRentals: 1,
      emptyRentals: 1,
      voiceRewardSessions: 2
    });
    expect(rentals.getRental(expired.id).status).toBe("expired");
    expect(rentals.getRental(empty.id).status).toBe("empty_deleted");
  });

  it("records failed Discord deletion and retries it during maintenance", async () => {
    const { db, rentals } = setup();
    const expired = rentals.startCreationPayment("guild", "alice", "削除再試行");
    rentals.completeCreation(expired.id, "channel-retry", new Date("2026-05-12T23:00:00.000Z"));
    let fetchCount = 0;
    const client = {
      guilds: { fetch: async () => ({ id: "guild" }) },
      channels: {
        fetch: async () => {
          fetchCount += 1;
          if (fetchCount === 1) throw new Error("Missing Permissions");
          return {
            isDMBased: () => false,
            delete: async () => undefined
          };
        }
      }
    } as unknown as Client;
    const maintenance = new MaintenanceTasks(
      db,
      client,
      { processGuild: async () => 0 } as unknown as VoiceStateRewardTracker,
      "guild"
    );

    await expect(maintenance.runOnce(new Date("2026-05-13T00:30:00.000Z"))).resolves.toMatchObject({ expiredRentals: 1 });
    expect(rentals.getRental(expired.id)).toMatchObject({ status: "expired", channel_id: "channel-retry" });
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM rental_voice_events WHERE type = 'discord_delete_failed'").get()
    ).toEqual({ count: 1 });

    await expect(maintenance.runOnce(new Date("2026-05-13T00:31:00.000Z"))).resolves.toMatchObject({ expiredRentals: 0 });
    expect(rentals.getRental(expired.id).channel_id).toBeNull();
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM rental_voice_events WHERE type = 'discord_delete_succeeded'").get()
    ).toEqual({ count: 1 });
  });

  it("resets maintenance running flag after a failure so the next tick can run", async () => {
    const { db } = setup();
    let shouldFail = true;
    const client = {
      guilds: { fetch: async () => ({ id: "guild" }) },
      channels: { fetch: async () => null }
    } as unknown as Client;
    const voiceRewards = {
      processGuild: async () => {
        if (shouldFail) {
          shouldFail = false;
          throw new Error("checkpoint failed");
        }
        return 3;
      }
    } as unknown as VoiceStateRewardTracker;
    const maintenance = new MaintenanceTasks(db, client, voiceRewards, "guild");

    await expect(maintenance.runOnce(new Date("2026-05-13T00:00:00.000Z"))).rejects.toThrow("checkpoint failed");
    await expect(maintenance.runOnce(new Date("2026-05-13T00:01:00.000Z"))).resolves.toEqual({
      expiredRentals: 0,
      emptyRentals: 0,
      voiceRewardSessions: 3
    });
  });

  it("skips overlapping maintenance runs", async () => {
    const { db } = setup();
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = {
      guilds: { fetch: async () => ({ id: "guild" }) },
      channels: { fetch: async () => null }
    } as unknown as Client;
    const voiceRewards = {
      processGuild: async () => {
        await started;
        return 1;
      }
    } as unknown as VoiceStateRewardTracker;
    const maintenance = new MaintenanceTasks(db, client, voiceRewards, "guild");

    const first = maintenance.runOnce(new Date("2026-05-13T00:00:00.000Z"));
    await expect(maintenance.runOnce(new Date("2026-05-13T00:00:00.000Z"))).resolves.toEqual({
      expiredRentals: 0,
      emptyRentals: 0,
      voiceRewardSessions: 0
    });
    release();
    await expect(first).resolves.toEqual({ expiredRentals: 0, emptyRentals: 0, voiceRewardSessions: 1 });
  });

  it("updates rental VC empty timestamps from voiceStateUpdate", () => {
    const { db, rentals } = setup();
    const rental = rentals.startCreationPayment("guild", "alice", "作業部屋");
    rentals.completeCreation(rental.id, "channel-1", new Date("2026-05-13T00:00:00.000Z"));
    const tracker = new VoiceStateRewardTracker(db);

    tracker.handle(voiceState({ channelId: null, memberCount: 0 }), voiceState({ channelId: "channel-1", memberCount: 1 }));
    expect(rentals.getRental(rental.id).last_empty_at).toBeNull();

    tracker.handle(voiceState({ channelId: "channel-1", memberCount: 0 }), voiceState({ channelId: null, memberCount: 0 }));
    expect(rentals.getRental(rental.id).last_empty_at).not.toBeNull();

    tracker.handle(voiceState({ channelId: null, memberCount: 0 }), voiceState({ channelId: "channel-1", memberCount: 1 }));
    expect(rentals.getRental(rental.id).last_empty_at).toBeNull();
  });

  it("grants only usage permissions to rental VC owner during Discord channel creation", async () => {
    const { db, economy } = setup();
    economy.adminAdjust({
      guildId: "guild",
      targetUserId: "owner",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 100,
      reason: "作成テスト"
    });
    type CreateOptions = {
      name: string;
      type: ChannelType;
      permissionOverwrites?: Array<{ id: string; allow: bigint[] }>;
    };
    const createdOptions: CreateOptions[] = [];
    const guild = {
      channels: {
        create: async (options: CreateOptions) => {
          createdOptions.push(options);
          return { id: "voice-created" };
        }
      }
    };
    const client = { user: { id: "bot" }, channels: { fetch: async () => null } } as never;
    const handlers = new CommandHandlers(db, client, { adminAllowAll: true });
    const rent = rentalInteraction("vc-rent", { strings: { name: "作業部屋" }, guild, userId: "owner" });

    await handlers.handle(rent as never);

    const createOptions = createdOptions[0];
    expect(createOptions).toBeDefined();
    const ownerOverwrite = createOptions?.permissionOverwrites?.find((overwrite: { id: string }) => overwrite.id === "owner");
    expect(ownerOverwrite?.allow).toEqual(
      expect.arrayContaining([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.Connect,
        PermissionFlagsBits.Speak,
        PermissionFlagsBits.Stream,
        PermissionFlagsBits.UseVAD
      ])
    );
    expect(ownerOverwrite?.allow).not.toContain(PermissionFlagsBits.ManageChannels);
    expect(ownerOverwrite?.allow).not.toContain(PermissionFlagsBits.ManageRoles);
    expect(rent.replyContent).toContain("レンタルVCを作成しました。");
  });
});

function voiceState(input: { channelId: string | null; memberCount: number }) {
  const channel = input.channelId
    ? {
        members: {
          filter: () => ({ size: input.memberCount })
        }
      }
    : null;
  return {
    id: "alice",
    guild: { id: "guild", afkChannelId: null },
    channelId: input.channelId,
    channel,
    selfMute: false,
    selfDeaf: false,
    member: {
      roles: {
        cache: {
          map: () => []
        }
      }
    }
  } as never;
}

function rentalInteraction(
  commandName: string,
  values: {
    strings?: Record<string, string>;
    integers?: Record<string, number>;
    guild?: unknown;
    userId?: string;
  }
) {
  const commandInteraction = {
    commandName,
    guildId: "guild",
    guild: values.guild,
    user: { id: values.userId ?? "alice", username: values.userId ?? "alice" },
    member: { roles: [] },
    memberPermissions: { has: () => false },
    deferred: false,
    replied: false,
    replyContent: "",
    options: {
      getString: (name: string, required?: boolean) => {
        const value = values.strings?.[name] ?? null;
        if (required && value === null) throw new Error(`missing string ${name}`);
        return value;
      },
      getInteger: (name: string, required?: boolean) => {
        const value = values.integers?.[name] ?? null;
        if (required && value === null) throw new Error(`missing integer ${name}`);
        return value;
      }
    },
    deferReply: async () => {
      commandInteraction.deferred = true;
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
