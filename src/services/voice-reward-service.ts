import type { SqliteDatabase } from "../db/database.js";
import { DomainError } from "../shared/errors.js";
import { parseJsonArray } from "../shared/json.js";
import { jstDayKey, nowIso } from "../shared/time.js";
import { EconomyService } from "./economy-service.js";
import { SettingsService } from "./settings-service.js";

export interface VoiceEligibilityContext {
  channelId: string;
  memberRoleIds: string[];
  channelMemberCount: number;
  isAfk: boolean;
  selfMute: boolean;
  selfDeaf: boolean;
}

export class VoiceRewardService {
  private readonly settings: SettingsService;
  private readonly economy: EconomyService;

  constructor(private readonly db: SqliteDatabase) {
    this.settings = new SettingsService(db);
    this.economy = new EconomyService(db);
  }

  startSession(guildId: string, userId: string, voiceChannelId: string): number {
    const now = nowIso();
    const active = this.db
      .prepare(
        `SELECT id, voice_channel_id
         FROM voice_reward_sessions
         WHERE guild_id = ? AND user_id = ? AND status = 'active'
         ORDER BY id DESC
         LIMIT 1`
      )
      .get(guildId, userId) as { id: number; voice_channel_id: string } | undefined;
    if (active?.voice_channel_id === voiceChannelId) {
      return active.id;
    }
    if (active) {
      this.endSession(active.id);
    }
    const result = this.db
      .prepare(
        `INSERT INTO voice_reward_sessions (
          guild_id, user_id, voice_channel_id, joined_at, last_checked_at, eligible_seconds,
          rewarded_amount, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, 0, 'active', ?, ?)`
      )
      .run(guildId, userId, voiceChannelId, now, now, now, now);
    return Number(result.lastInsertRowid);
  }

  endSession(sessionId: number): void {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE voice_reward_sessions
         SET left_at = ?,
             status = CASE WHEN rewarded_amount > 0 THEN 'reward_calculated' ELSE 'ended' END,
             updated_at = ?
         WHERE id = ?`
      )
      .run(now, now, sessionId);
  }

  listActiveSessions(guildId: string): Array<{ id: number; user_id: string; voice_channel_id: string }> {
    return this.db
      .prepare("SELECT id, user_id, voice_channel_id FROM voice_reward_sessions WHERE guild_id = ? AND status = 'active'")
      .all(guildId) as Array<{ id: number; user_id: string; voice_channel_id: string }>;
  }

  getSession(sessionId: number): { id: number; joined_at: string } {
    return this.db.prepare("SELECT id, joined_at FROM voice_reward_sessions WHERE id = ?").get(sessionId) as {
      id: number;
      joined_at: string;
    };
  }

  checkpointSession(input: {
    guildId: string;
    userId: string;
    sessionId: number;
    context: VoiceEligibilityContext;
    checkedAt?: Date;
  }): number {
    const checkedAt = input.checkedAt ?? new Date();
    const session = this.db
      .prepare(
        `SELECT id, eligible_seconds, last_checked_at
         FROM voice_reward_sessions
         WHERE id = ? AND guild_id = ? AND user_id = ? AND status = 'active'`
      )
      .get(input.sessionId, input.guildId, input.userId) as
      | { id: number; eligible_seconds: number; last_checked_at: string }
      | undefined;
    if (!session) return 0;

    const elapsedSeconds = Math.max(0, Math.floor((checkedAt.getTime() - Date.parse(session.last_checked_at)) / 1000));
    const addedEligibleSeconds = this.isEligible(input.guildId, input.userId, input.context) ? elapsedSeconds : 0;
    const eligibleSeconds = session.eligible_seconds + addedEligibleSeconds;
    this.db
      .prepare(
        `UPDATE voice_reward_sessions
         SET eligible_seconds = ?, last_checked_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(eligibleSeconds, checkedAt.toISOString(), nowIso(), input.sessionId);
    this.grantAccumulated({
      guildId: input.guildId,
      userId: input.userId,
      sessionId: input.sessionId,
      eligibleSeconds,
      at: checkedAt
    });
    return addedEligibleSeconds;
  }

  isEligible(guildId: string, userId: string, context: VoiceEligibilityContext): boolean {
    const rewardSettings = this.settings.getVoiceRewardSettings(guildId);
    const balance = this.economy.getBalance(guildId, userId);
    if (balance.walletFrozen || balance.bankFrozen) return false;
    if (context.isAfk || context.selfMute || context.selfDeaf) return false;
    if (context.channelMemberCount <= 1) return false;

    const eligibleChannels = parseJsonArray(rewardSettings.eligible_channel_ids_json);
    const excludedChannels = parseJsonArray(rewardSettings.excluded_channel_ids_json);
    const eligibleRoles = parseJsonArray(rewardSettings.eligible_role_ids_json);
    const excludedRoles = parseJsonArray(rewardSettings.excluded_role_ids_json);

    if (excludedChannels.includes(context.channelId)) return false;
    if (eligibleChannels.length > 0 && !eligibleChannels.includes(context.channelId)) return false;
    if (context.memberRoleIds.some((roleId) => excludedRoles.includes(roleId))) return false;
    if (eligibleRoles.length > 0 && !context.memberRoleIds.some((roleId) => eligibleRoles.includes(roleId))) {
      return false;
    }
    return true;
  }

  grantForEligibleSeconds(input: {
    guildId: string;
    userId: string;
    sessionId: number;
    eligibleSeconds: number;
    context: VoiceEligibilityContext;
    at?: Date;
  }): number {
    if (!this.isEligible(input.guildId, input.userId, input.context)) {
      return 0;
    }
    return this.grantAccumulated(input);
  }

  private grantAccumulated(input: {
    guildId: string;
    userId: string;
    sessionId: number;
    eligibleSeconds: number;
    at?: Date;
  }): number {
    const settings = this.settings.getVoiceRewardSettings(input.guildId);
    if (settings.cap_window !== "daily") {
      throw new DomainError("対応していないVC報酬上限単位です。", "unsupported_cap_window");
    }
    const balance = this.economy.getBalance(input.guildId, input.userId);
    if (balance.walletFrozen || balance.bankFrozen) return 0;

    const session = this.db
      .prepare("SELECT rewarded_amount FROM voice_reward_sessions WHERE id = ? AND guild_id = ? AND user_id = ?")
      .get(input.sessionId, input.guildId, input.userId) as { rewarded_amount: number } | undefined;
    if (!session) {
      throw new DomainError("VC報酬セッションが見つかりません。", "voice_session_not_found");
    }

    const intervals = Math.floor(input.eligibleSeconds / (settings.interval_minutes * 60));
    const earnedTotal = intervals * settings.reward_amount;
    const rawAmount = Math.max(0, earnedTotal - session.rewarded_amount);
    if (rawAmount <= 0) return 0;

    const windowKey = jstDayKey(input.at ?? new Date());
    const alreadyGranted = this.sumGranted(input.guildId, input.userId, windowKey);
    const amount = Math.max(0, Math.min(rawAmount, settings.cap_amount - alreadyGranted));
    if (amount <= 0) return 0;

    const fn = this.db.transaction(() => {
      const wallet = this.economy.getWallet(input.guildId, input.userId);
      this.db
        .prepare("UPDATE wallets SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(wallet.balance + amount, nowIso(), input.guildId, input.userId);
      const transactionId = this.economy.createTransaction({
        guildId: input.guildId,
        type: "voice_reward",
        fromUserId: null,
        toUserId: input.userId,
        walletDelta: amount,
        bankDelta: 0,
        amount,
        reason: "VC浮上ボーナス",
        actorUserId: input.userId,
        source: "voice_reward",
        relatedEntityType: "voice_reward_session",
        relatedEntityId: String(input.sessionId)
      });
      this.db
        .prepare(
          `INSERT INTO voice_reward_grants (
            guild_id, user_id, session_id, transaction_id, amount, window_key, granted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(input.guildId, input.userId, input.sessionId, transactionId, amount, windowKey, nowIso());
      this.db
        .prepare(
          `UPDATE voice_reward_sessions
           SET rewarded_amount = rewarded_amount + ?,
               status = CASE WHEN status = 'ended' THEN 'reward_calculated' ELSE status END,
               updated_at = ?
           WHERE id = ?`
        )
        .run(amount, nowIso(), input.sessionId);
    });
    fn();
    return amount;
  }

  private sumGranted(guildId: string, userId: string, windowKey: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS total
         FROM voice_reward_grants
         WHERE guild_id = ? AND user_id = ? AND window_key = ?`
      )
      .get(guildId, userId, windowKey) as { total: number };
    return row.total;
  }
}
