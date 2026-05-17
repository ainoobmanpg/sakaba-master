import { MessageFlags, type ChatInputCommandInteraction } from "discord.js";

export interface SendableChannel {
  id?: string;
  send(content: string): Promise<unknown>;
}

export interface SendLogResult {
  status: "sent" | "failed" | "not_configured";
  channelId: string | null;
  messageId: string | null;
  error?: string;
}

export async function replyEphemeral(interaction: ChatInputCommandInteraction, content: string): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

export async function sendLog(channel: SendableChannel | null, content: string): Promise<SendLogResult> {
  if (!channel) return { status: "not_configured", channelId: null, messageId: null };
  try {
    const message = await channel.send(content);
    return {
      status: "sent",
      channelId: channel.id ?? messageChannelId(message),
      messageId: messageId(message)
    };
  } catch (error) {
    return {
      status: "failed",
      channelId: channel.id ?? null,
      messageId: null,
      error: formatLogError(error)
    };
  }
}

function messageId(message: unknown): string | null {
  if (message && typeof message === "object" && "id" in message && typeof message.id === "string") {
    return message.id;
  }
  return null;
}

function messageChannelId(message: unknown): string | null {
  if (message && typeof message === "object" && "channelId" in message && typeof message.channelId === "string") {
    return message.channelId;
  }
  return null;
}

function formatLogError(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message.slice(0, 200);
  }
  return "Discordログ送信に失敗しました。";
}
