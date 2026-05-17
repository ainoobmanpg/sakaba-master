import { describe, expect, it } from "vitest";
import { applicationCommands } from "../src/discord/commands.js";

describe("discord command definitions", () => {
  it("defines the required user and admin command names", () => {
    const names = applicationCommands.map((command) => command.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "balance",
        "bank",
        "pay",
        "history",
        "vc-rent",
        "vc-extend",
        "vc-delete",
        "admin-balance",
        "admin-freeze",
        "admin-history",
        "admin-vc",
        "admin-reward",
        "admin-maintenance",
        "admin-config"
      ])
    );
  });

  it("defines operational admin subcommands for inspection and recovery", () => {
    expect(subcommandNames("admin-freeze")).toEqual(expect.arrayContaining(["freeze", "unfreeze", "status"]));
    expect(subcommandNames("admin-history")).toEqual(expect.arrayContaining(["transactions", "audit"]));
    expect(subcommandNames("admin-vc")).toEqual(
      expect.arrayContaining(["list", "show", "delete", "extend", "owner", "settings", "settings-show", "settings-clear"])
    );
    expect(subcommandNames("admin-reward")).toEqual(expect.arrayContaining(["show", "set", "clear"]));
    expect(subcommandNames("admin-maintenance")).toEqual(["run"]);
    expect(subcommandNames("admin-config")).toEqual(
      expect.arrayContaining(["show", "currency", "log-channel", "admin-roles", "admin-roles-clear"])
    );
  });

  it("places required options before optional options for Discord API validation", () => {
    for (const command of applicationCommands) {
      expectRequiredOptionsFirst(command.options ?? []);
    }
  });
});

function subcommandNames(commandName: string): string[] {
  const command = applicationCommands.find((item) => item.name === commandName);
  if (!command?.options) return [];
  return command.options.map((option) => option.name);
}

function expectRequiredOptionsFirst(options: Array<{ required?: boolean; options?: unknown[] }>): void {
  let sawOptional = false;
  for (const option of options) {
    if (option.required === false) sawOptional = true;
    if (option.required === true && sawOptional) {
      throw new Error("required option appears after optional option");
    }
    expectRequiredOptionsFirst((option.options as Array<{ required?: boolean; options?: unknown[] }> | undefined) ?? []);
  }
}
