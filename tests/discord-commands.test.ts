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
        "admin-config"
      ])
    );
  });

  it("places required options before optional options for Discord API validation", () => {
    for (const command of applicationCommands) {
      expectRequiredOptionsFirst(command.options ?? []);
    }
  });
});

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
