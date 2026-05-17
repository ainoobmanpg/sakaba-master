import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";
import { isAdmin } from "../src/discord/permissions.js";
import { warnUnsafeProductionConfig } from "../src/config.js";
import { openMemoryDatabase } from "../src/db/database.js";
import { SettingsService } from "../src/services/settings-service.js";

describe("admin permissions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("allows every guild member only when ADMIN_ALLOW_ALL is enabled", () => {
    const db = openMemoryDatabase();
    const settings = new SettingsService(db);
    settings.bootstrapGuild({ guildId: "guild" });
    const interaction = {
      guildId: "guild",
      member: { roles: [] },
      memberPermissions: { has: () => false }
    } as unknown as ChatInputCommandInteraction;

    expect(isAdmin(interaction, settings)).toBe(false);
    expect(isAdmin(interaction, settings, { adminAllowAll: true })).toBe(true);
  });

  it("warns when temporary all-admin mode is enabled in production", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    warnUnsafeProductionConfig({ adminAllowAll: true }, "production");

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ADMIN_ALLOW_ALL=true"));
  });
});
