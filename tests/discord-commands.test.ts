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
});
