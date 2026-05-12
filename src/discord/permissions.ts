import type { ChatInputCommandInteraction, GuildMemberRoleManager } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import { parseJsonArray } from "../shared/json.js";
import { SettingsService } from "../services/settings-service.js";

export function isAdmin(
  interaction: ChatInputCommandInteraction,
  settings: SettingsService,
  options: { adminAllowAll?: boolean } = {}
): boolean {
  if (!interaction.guildId || !interaction.member) return false;
  if (options.adminAllowAll) return true;
  const memberPermissions = interaction.memberPermissions;
  if (memberPermissions?.has(PermissionFlagsBits.Administrator)) return true;

  const adminRoleIds = parseJsonArray(settings.getGuildSettings(interaction.guildId).admin_role_ids_json);
  const roles = interaction.member.roles as GuildMemberRoleManager | string[];
  if (Array.isArray(roles)) {
    return roles.some((roleId) => adminRoleIds.includes(roleId));
  }
  return roles.cache.some((role) => adminRoleIds.includes(role.id));
}
