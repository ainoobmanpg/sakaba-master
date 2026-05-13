import { describe, expect, it } from "vitest";
import type { Client } from "discord.js";
import { openMemoryDatabase } from "../src/db/database.js";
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
