import type { Client } from "discord.js";
import type { SqliteDatabase } from "../db/database.js";
import { RentalVoiceService } from "../services/rental-voice-service.js";
import { VoiceStateRewardTracker } from "./voice-state-rewards.js";

export class MaintenanceTasks {
  private readonly rentals: RentalVoiceService;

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

  async runOnce(now = new Date()): Promise<void> {
    await this.processVoiceRewards();
    await this.processRentalVoiceCleanup(now);
  }

  private async processVoiceRewards(): Promise<void> {
    const guild = await this.client.guilds.fetch(this.guildId).catch(() => null);
    if (!guild) return;
    await this.voiceRewards.processGuild(guild);
  }

  private async processRentalVoiceCleanup(now: Date): Promise<void> {
    const dueRentals = [...this.rentals.listExpired(now), ...this.rentals.listEmpty(now)];
    const seen = new Set<number>();
    for (const rental of dueRentals) {
      if (seen.has(rental.id)) continue;
      seen.add(rental.id);
      const type = rental.expires_at && rental.expires_at <= now.toISOString() ? "expired" : "empty_deleted";
      this.rentals.markDeleted(rental.id, "system", type);
      await this.tryDeleteDiscordChannel(rental.channel_id);
    }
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
