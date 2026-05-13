import { describe, expect, it } from "vitest";
import { openMemoryDatabase } from "../src/db/database.js";
import { EconomyService } from "../src/services/economy-service.js";
import { SettingsService } from "../src/services/settings-service.js";
import { VoiceRewardService } from "../src/services/voice-reward-service.js";

function setup() {
  const db = openMemoryDatabase();
  new SettingsService(db).bootstrapGuild({ guildId: "guild" });
  return {
    db,
    economy: new EconomyService(db),
    voice: new VoiceRewardService(db)
  };
}

const eligibleContext = {
  channelId: "voice",
  memberRoleIds: ["member"],
  channelMemberCount: 2,
  isAfk: false,
  selfMute: false,
  selfDeaf: false
};

describe("voice reward service", () => {
  it("grants 150 gold per 30 minutes and respects the daily 600 cap", () => {
    const { economy, voice } = setup();
    const sessionId = voice.startSession("guild", "alice", "voice");

    expect(
      voice.grantForEligibleSeconds({
        guildId: "guild",
        userId: "alice",
        sessionId,
        eligibleSeconds: 2 * 60 * 60,
        context: eligibleContext,
        at: new Date("2026-05-13T12:00:00.000Z")
      })
    ).toBe(600);
    expect(
      voice.grantForEligibleSeconds({
        guildId: "guild",
        userId: "alice",
        sessionId,
        eligibleSeconds: 30 * 60,
        context: eligibleContext,
        at: new Date("2026-05-13T13:00:00.000Z")
      })
    ).toBe(0);
    expect(economy.getBalance("guild", "alice").wallet).toBe(600);
  });

  it("uses JST calendar days for the daily cap", () => {
    const { economy, voice } = setup();
    const sessionId = voice.startSession("guild", "alice", "voice");

    expect(
      voice.grantForEligibleSeconds({
        guildId: "guild",
        userId: "alice",
        sessionId,
        eligibleSeconds: 4 * 30 * 60,
        context: eligibleContext,
        at: new Date("2026-05-13T14:50:00.000Z")
      })
    ).toBe(600);
    expect(
      voice.grantForEligibleSeconds({
        guildId: "guild",
        userId: "alice",
        sessionId,
        eligibleSeconds: 5 * 30 * 60,
        context: eligibleContext,
        at: new Date("2026-05-13T15:10:00.000Z")
      })
    ).toBe(150);

    expect(economy.getBalance("guild", "alice").wallet).toBe(750);
  });

  it("does not grant for solo, AFK, muted, deafened, frozen, excluded channel, or excluded role", () => {
    const { db, economy, voice } = setup();
    const settings = new SettingsService(db);
    settings.updateVoiceRewardSettings("guild", {
      excluded_channel_ids_json: JSON.stringify(["excluded"]),
      excluded_role_ids_json: JSON.stringify(["blocked"])
    });
    const sessionId = voice.startSession("guild", "alice", "voice");

    const cases = [
      { ...eligibleContext, channelMemberCount: 1 },
      { ...eligibleContext, isAfk: true },
      { ...eligibleContext, selfMute: true },
      { ...eligibleContext, selfDeaf: true },
      { ...eligibleContext, channelId: "excluded" },
      { ...eligibleContext, memberRoleIds: ["blocked"] }
    ];

    for (const context of cases) {
      expect(
        voice.grantForEligibleSeconds({
          guildId: "guild",
          userId: "alice",
          sessionId,
          eligibleSeconds: 30 * 60,
          context
        })
      ).toBe(0);
    }

    economy.freeze("guild", "alice", "all", "admin", "調査");
    expect(
      voice.grantForEligibleSeconds({
        guildId: "guild",
        userId: "alice",
        sessionId,
        eligibleSeconds: 30 * 60,
        context: eligibleContext
      })
    ).toBe(0);
  });

  it("keeps active sessions in the database for restart recovery", () => {
    const { voice } = setup();
    const sessionId = voice.startSession("guild", "alice", "voice");
    expect(voice.listActiveSessions("guild")).toEqual([{ id: sessionId, user_id: "alice", voice_channel_id: "voice" }]);
  });

  it("does not create duplicate active sessions for the same user", () => {
    const { voice } = setup();
    const firstSessionId = voice.startSession("guild", "alice", "voice");
    const duplicateSessionId = voice.startSession("guild", "alice", "voice");

    expect(duplicateSessionId).toBe(firstSessionId);
    expect(voice.listActiveSessions("guild")).toEqual([{ id: firstSessionId, user_id: "alice", voice_channel_id: "voice" }]);
  });

  it("does not double count already rewarded time in the same session", () => {
    const { economy, voice } = setup();
    const sessionId = voice.startSession("guild", "alice", "voice");

    expect(
      voice.grantForEligibleSeconds({
        guildId: "guild",
        userId: "alice",
        sessionId,
        eligibleSeconds: 30 * 60,
        context: eligibleContext,
        at: new Date("2026-05-13T12:00:00.000Z")
      })
    ).toBe(150);
    expect(
      voice.grantForEligibleSeconds({
        guildId: "guild",
        userId: "alice",
        sessionId,
        eligibleSeconds: 60 * 60,
        context: eligibleContext,
        at: new Date("2026-05-13T12:30:00.000Z")
      })
    ).toBe(150);
    expect(economy.getBalance("guild", "alice").wallet).toBe(300);
  });

  it("checkpoints only eligible periods before granting", () => {
    const { db, economy, voice } = setup();
    const sessionId = voice.startSession("guild", "alice", "voice");
    db.prepare("UPDATE voice_reward_sessions SET last_checked_at = ? WHERE id = ?").run(
      "2026-05-13T12:00:00.000Z",
      sessionId
    );

    voice.checkpointSession({
      guildId: "guild",
      userId: "alice",
      sessionId,
      checkedAt: new Date("2026-05-13T12:20:00.000Z"),
      context: { ...eligibleContext, selfMute: true }
    });
    expect(economy.getBalance("guild", "alice").wallet).toBe(0);

    voice.checkpointSession({
      guildId: "guild",
      userId: "alice",
      sessionId,
      checkedAt: new Date("2026-05-13T12:50:00.000Z"),
      context: eligibleContext
    });
    expect(economy.getBalance("guild", "alice").wallet).toBe(150);
  });

  it("pays already accumulated eligible time even if the current checkpoint is muted", () => {
    const { db, economy, voice } = setup();
    const sessionId = voice.startSession("guild", "alice", "voice");
    db.prepare("UPDATE voice_reward_sessions SET last_checked_at = ? WHERE id = ?").run(
      "2026-05-13T12:00:00.000Z",
      sessionId
    );

    voice.checkpointSession({
      guildId: "guild",
      userId: "alice",
      sessionId,
      checkedAt: new Date("2026-05-13T12:30:00.000Z"),
      context: eligibleContext
    });
    voice.checkpointSession({
      guildId: "guild",
      userId: "alice",
      sessionId,
      checkedAt: new Date("2026-05-13T12:35:00.000Z"),
      context: { ...eligibleContext, selfMute: true }
    });

    expect(economy.getBalance("guild", "alice").wallet).toBe(150);
  });
});
