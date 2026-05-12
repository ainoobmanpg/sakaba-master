import type { ChatInputCommandInteraction } from "discord.js";

export interface SendableChannel {
  send(content: string): Promise<unknown>;
}

export async function replyEphemeral(interaction: ChatInputCommandInteraction, content: string): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ content, ephemeral: true });
    return;
  }
  await interaction.reply({ content, ephemeral: true });
}

export async function sendLog(channel: SendableChannel | null, content: string): Promise<void> {
  if (!channel) return;
  try {
    await channel.send(content);
  } catch {
    // DB監査ログを正とし、Discordログ送信失敗ではユーザー操作を失敗扱いにしない。
  }
}
