import { describe, expect, it, vi } from "vitest";
import { openMemoryDatabase } from "../src/db/database.js";
import { MaintenanceTasks } from "../src/discord/maintenance.js";
import { VoiceStateRewardTracker } from "../src/discord/voice-state-rewards.js";
import { createGracefulShutdownHandler } from "../src/shutdown.js";

describe("graceful shutdown", () => {
  it("stops maintenance, destroys the Discord client, and closes the database once", async () => {
    const calls: string[] = [];
    const shutdown = createGracefulShutdownHandler({
      maintenance: { stop: () => calls.push("maintenance.stop") },
      client: { destroy: () => calls.push("client.destroy") },
      db: { close: () => calls.push("db.close") },
      logger: { log: () => undefined, error: () => undefined }
    });

    await shutdown("SIGTERM");
    await shutdown("SIGTERM");

    expect(calls).toEqual(["maintenance.stop", "client.destroy", "db.close"]);
  });
});

describe("maintenance task lifecycle", () => {
  it("can stop the periodic interval", async () => {
    vi.useFakeTimers();
    const db = openMemoryDatabase();
    const client = {
      guilds: {
        fetch: vi.fn(async () => null)
      }
    };
    const maintenance = new MaintenanceTasks(db, client as never, new VoiceStateRewardTracker(db), "guild");

    try {
      maintenance.start();
      await Promise.resolve();
      expect(client.guilds.fetch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(client.guilds.fetch).toHaveBeenCalledTimes(2);

      maintenance.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(client.guilds.fetch).toHaveBeenCalledTimes(2);
    } finally {
      maintenance.stop();
      db.close();
      vi.useRealTimers();
    }
  });
});
