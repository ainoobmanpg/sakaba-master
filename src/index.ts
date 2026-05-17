import { Client, Events, GatewayIntentBits } from "discord.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/database.js";
import { CommandHandlers } from "./discord/handlers.js";
import { MaintenanceTasks } from "./discord/maintenance.js";
import { createGracefulShutdownHandler } from "./shutdown.js";
import { VoiceStateRewardTracker } from "./discord/voice-state-rewards.js";
import { SettingsService } from "./services/settings-service.js";

const config = loadConfig();
const db = openDatabase(config.databasePath);
const settings = new SettingsService(db);
settings.bootstrapGuild({
  guildId: config.guildId,
  appName: config.appName,
  botDisplayName: config.botDisplayName,
  adminRoleIds: config.adminRoleIds,
  logChannelId: config.logChannelId
});

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildVoiceStates]
});
const voiceRewards = new VoiceStateRewardTracker(db);
const maintenance = new MaintenanceTasks(db, client, voiceRewards, config.guildId);
const handlers = new CommandHandlers(db, client, { adminAllowAll: config.adminAllowAll, maintenance });
const shutdown = createGracefulShutdownHandler({ maintenance, client, db });

client.once(Events.ClientReady, () => {
  console.log(`${client.user?.tag ?? "Bot"} is ready.`);
  maintenance.start();
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  await handlers.handle(interaction);
});

client.on("voiceStateUpdate", (oldState, newState) => {
  try {
    voiceRewards.handle(oldState, newState);
  } catch (error) {
    console.error("voiceStateUpdate の処理に失敗しました。", error);
  }
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown(signal)
      .then(() => {
        process.exit(0);
      })
      .catch(() => {
        process.exit(1);
      });
  });
}

await client.login(config.discordToken);
