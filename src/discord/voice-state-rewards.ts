import type { Guild, VoiceState } from "discord.js";
import type { SqliteDatabase } from "../db/database.js";
import { VoiceRewardService } from "../services/voice-reward-service.js";

export class VoiceStateRewardTracker {
  private readonly rewards: VoiceRewardService;

  constructor(db: SqliteDatabase) {
    this.rewards = new VoiceRewardService(db);
  }

  handle(oldState: VoiceState, newState: VoiceState): void {
    const guildId = newState.guild.id;
    const userId = newState.id;
    const oldChannelId = oldState.channelId;
    const newChannelId = newState.channelId;

    if (!oldChannelId && newChannelId) {
      this.rewards.startSession(guildId, userId, newChannelId);
      return;
    }

    if (oldChannelId && oldChannelId !== newChannelId) {
      this.finishLatestActiveSession(oldState);
      if (newChannelId) {
        this.rewards.startSession(guildId, userId, newChannelId);
      }
      return;
    }

    if (oldChannelId && !newChannelId) {
      this.finishLatestActiveSession(oldState);
    }
  }

  async processGuild(guild: Guild): Promise<number> {
    const sessions = this.rewards.listActiveSessions(guild.id);
    for (const session of sessions) {
      const member = await guild.members.fetch(session.user_id).catch(() => null);
      const voice = member?.voice;
      if (!member || voice?.channelId !== session.voice_channel_id) {
        this.rewards.endSession(session.id);
        continue;
      }
      const channelMemberCount = voice.channel?.members.filter((channelMember) => !channelMember.user.bot).size ?? 0;
      this.rewards.checkpointSession({
        guildId: guild.id,
        userId: session.user_id,
        sessionId: session.id,
        context: {
          channelId: session.voice_channel_id,
          memberRoleIds: member.roles.cache.map((role) => role.id),
          channelMemberCount,
          isAfk: guild.afkChannelId === session.voice_channel_id,
          selfMute: voice.selfMute ?? false,
          selfDeaf: voice.selfDeaf ?? false
        }
      });
    }
    return sessions.length;
  }

  private finishLatestActiveSession(state: VoiceState): void {
    const sessions = this.rewards
      .listActiveSessions(state.guild.id)
      .filter((session) => session.user_id === state.id && session.voice_channel_id === state.channelId);
    const session = sessions.at(-1);
    if (!session) return;

    const channelMemberCount = state.channel?.members.filter((member) => !member.user.bot).size ?? 0;
    const roles = state.member?.roles.cache.map((role) => role.id) ?? [];
    this.rewards.checkpointSession({
      guildId: state.guild.id,
      userId: state.id,
      sessionId: session.id,
      context: {
        channelId: state.channelId as string,
        memberRoleIds: roles,
        channelMemberCount,
        isAfk: state.guild.afkChannelId === state.channelId,
        selfMute: state.selfMute ?? false,
        selfDeaf: state.selfDeaf ?? false
      }
    });
    this.rewards.endSession(session.id);
  }

}
