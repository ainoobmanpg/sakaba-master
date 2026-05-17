import type { Client } from "discord.js";
import type { SqliteDatabase } from "../db/database.js";
import { RentalVoiceService } from "../services/rental-voice-service.js";
import { VoiceStateRewardTracker } from "./voice-state-rewards.js";

export interface MaintenanceRunResult {
  expiredRentals: number;
  emptyRentals: number;
  voiceRewardSessions: number;
}

export class MaintenanceTasks {
  private readonly rentals: RentalVoiceService;
  private running = false;
  private interval: NodeJS.Timeout | null = null;

  constructor(
    db: SqliteDatabase,
    private readonly client: Client,
    private readonly voiceRewards: VoiceStateRewardTracker,
    private readonly guildId: string
  ) {
    this.rentals = new RentalVoiceService(db);
  }

  start(): void {
    if (this.interval) return;
    void this.runOnce().catch((error) => {
      console.error("メンテナンス処理に失敗しました。", error);
    });
    this.interval = setInterval(() => {
      void this.runOnce().catch((error) => {
        console.error("メンテナンス処理に失敗しました。", error);
      });
    }, 60_000);
  }

  stop(): void {
    if (!this.interval) return;
    clearInterval(this.interval);
    this.interval = null;
  }

  async runOnce(now = new Date()): Promise<MaintenanceRunResult> {
    if (this.running) {
      return { expiredRentals: 0, emptyRentals: 0, voiceRewardSessions: 0 };
    }
    this.running = true;
    try {
      const voiceRewardSessions = await this.processVoiceRewards();
      const cleanup = await this.processRentalVoiceCleanup(now);
      return {
        ...cleanup,
        voiceRewardSessions
      };
    } finally {
      this.running = false;
    }
  }

  private async processVoiceRewards(): Promise<number> {
    const guild = await this.client.guilds.fetch(this.guildId).catch(() => null);
    if (!guild) return 0;
    return this.voiceRewards.processGuild(guild);
  }

  private async processRentalVoiceCleanup(now: Date): Promise<Pick<MaintenanceRunResult, "expiredRentals" | "emptyRentals">> {
    const seen = new Set<number>();
    let expiredRentals = 0;
    let emptyRentals = 0;

    for (const rental of this.rentals.listExpired(now)) {
      if (seen.has(rental.id)) continue;
      seen.add(rental.id);
      this.rentals.markDeleted(rental.id, "system", "expired");
      expiredRentals += 1;
      await this.tryDeleteRentalDiscordChannel(rental.id, rental.channel_id, "system");
    }

    for (const rental of this.rentals.listEmpty(now)) {
      if (seen.has(rental.id)) continue;
      seen.add(rental.id);
      this.rentals.markDeleted(rental.id, "system", "empty_deleted");
      emptyRentals += 1;
      await this.tryDeleteRentalDiscordChannel(rental.id, rental.channel_id, "system");
    }

    for (const rental of this.rentals.listPendingDiscordDeletion()) {
      if (seen.has(rental.id)) continue;
      seen.add(rental.id);
      await this.tryDeleteRentalDiscordChannel(rental.id, rental.channel_id, "system");
    }

    return { expiredRentals, emptyRentals };
  }

  private async tryDeleteRentalDiscordChannel(rentalVoiceChannelId: number, channelId: string | null, actorUserId: string): Promise<void> {
    if (!channelId) return;
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (channel?.isDMBased()) {
        this.rentals.recordDiscordDeletionFailure(rentalVoiceChannelId, actorUserId, "DMチャンネルは削除対象外です。");
        return;
      }
      if (channel) {
        await channel.delete();
      }
      this.rentals.recordDiscordDeletionSuccess(rentalVoiceChannelId, actorUserId, channelId);
    } catch (error) {
      this.rentals.recordDiscordDeletionFailure(rentalVoiceChannelId, actorUserId, formatDeletionError(error));
    }
  }
}

function formatDeletionError(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message.slice(0, 200);
  }
  return "Discordチャンネル削除に失敗しました。";
}
