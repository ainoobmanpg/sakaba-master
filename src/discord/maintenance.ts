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

  constructor(
    db: SqliteDatabase,
    private readonly client: Client,
    private readonly voiceRewards: VoiceStateRewardTracker,
    private readonly guildId: string
  ) {
    this.rentals = new RentalVoiceService(db);
  }

  start(): void {
    void this.runOnce();
    setInterval(() => {
      void this.runOnce();
    }, 60_000);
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
      await this.tryDeleteDiscordChannel(rental.channel_id);
    }

    for (const rental of this.rentals.listEmpty(now)) {
      if (seen.has(rental.id)) continue;
      seen.add(rental.id);
      this.rentals.markDeleted(rental.id, "system", "empty_deleted");
      emptyRentals += 1;
      await this.tryDeleteDiscordChannel(rental.channel_id);
    }

    return { expiredRentals, emptyRentals };
  }

  private async tryDeleteDiscordChannel(channelId: string | null): Promise<void> {
    if (!channelId) return;
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (channel?.isDMBased()) return;
      await channel?.delete();
    } catch {
      // DB上の削除イベントを正とし、Discord API失敗は次回調査対象にする。
    }
  }
}
