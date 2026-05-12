import { REST, Routes } from "discord.js";
import { loadConfig } from "./config.js";
import { applicationCommands } from "./discord/commands.js";

const config = loadConfig();
const rest = new REST({ version: "10" }).setToken(config.discordToken);

await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), {
  body: applicationCommands
});

console.log(`${applicationCommands.length} commands deployed.`);
