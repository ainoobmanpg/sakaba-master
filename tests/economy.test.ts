import { describe, expect, it } from "vitest";
import { openMemoryDatabase } from "../src/db/database.js";
import { DomainError } from "../src/shared/errors.js";
import { EconomyService } from "../src/services/economy-service.js";
import { SettingsService } from "../src/services/settings-service.js";

function setup() {
  const db = openMemoryDatabase();
  new SettingsService(db).bootstrapGuild({ guildId: "guild" });
  return { db, economy: new EconomyService(db) };
}

describe("economy service", () => {
  it("handles wallet, bank, transfer, and transaction history", () => {
    const { db, economy } = setup();

    economy.adminAdjust({
      guildId: "guild",
      targetUserId: "alice",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 1000,
      reason: "初期付与"
    });
    economy.deposit("guild", "alice", 300);
    economy.withdraw("guild", "alice", 100);
    economy.adminAdjust({
      guildId: "guild",
      targetUserId: "bob",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 1,
      reason: "初期付与"
    });
    economy.pay("guild", "alice", "bob", 200, "支払い");

    expect(economy.getBalance("guild", "alice")).toMatchObject({ wallet: 600, bank: 200 });
    expect(economy.getBalance("guild", "bob")).toMatchObject({ wallet: 201, bank: 0 });
    expect(economy.listUserTransactions("guild", "alice")).toHaveLength(4);
    expect(db.prepare("SELECT COUNT(*) AS count FROM transactions").get()).toEqual({ count: 5 });
  });

  it("rejects insufficient funds, frozen users, invalid amounts, and self transfer", () => {
    const { economy } = setup();
    economy.adminAdjust({
      guildId: "guild",
      targetUserId: "alice",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 100,
      reason: "初期付与"
    });

    expect(() => economy.pay("guild", "alice", "bob", 200, null)).toThrow(DomainError);
    expect(() => economy.pay("guild", "alice", "alice", 1, null)).toThrow(DomainError);
    expect(() => economy.deposit("guild", "alice", -1)).toThrow(DomainError);

    economy.freeze("guild", "alice", "all", "admin", "調査");
    expect(() => economy.pay("guild", "alice", "bob", 1, null)).toThrow(DomainError);
    expect(() => economy.deposit("guild", "alice", 1)).toThrow(DomainError);
  });

  it("requires admin reasons and writes audit logs with before and after state", () => {
    const { db, economy } = setup();

    expect(() =>
      economy.adminAdjust({
        guildId: "guild",
        targetUserId: "alice",
        actorUserId: "admin",
        account: "wallet",
        mode: "grant",
        amount: 100,
        reason: ""
      })
    ).toThrow(DomainError);

    economy.adminAdjust({
      guildId: "guild",
      targetUserId: "alice",
      actorUserId: "admin",
      account: "wallet",
      mode: "grant",
      amount: 100,
      reason: "補填"
    });

    const audit = db.prepare("SELECT * FROM admin_audit_logs").get() as {
      actor_user_id: string;
      target_user_id: string;
      reason: string;
      before_json: string;
      after_json: string;
    };
    expect(audit.actor_user_id).toBe("admin");
    expect(audit.target_user_id).toBe("alice");
    expect(audit.reason).toBe("補填");
    expect(JSON.parse(audit.before_json)).toMatchObject({ balance: 0 });
    expect(JSON.parse(audit.after_json)).toMatchObject({ balance: 100 });
  });

  it("unfreezes all active wallet and bank freeze records when target is all", () => {
    const { db, economy } = setup();
    economy.freeze("guild", "alice", "wallet", "admin", "財布調査");
    economy.freeze("guild", "alice", "bank", "admin", "銀行調査");

    economy.unfreeze("guild", "alice", "all", "admin", "解除");

    expect(economy.getBalance("guild", "alice")).toMatchObject({ walletFrozen: false, bankFrozen: false });
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM account_freezes WHERE guild_id = ? AND user_id = ? AND unfrozen_at IS NULL").get(
        "guild",
        "alice"
      )
    ).toEqual({ count: 0 });
  });

  it("returns freeze status and filters admin audit logs by user and limit", () => {
    const { economy } = setup();
    economy.freeze("guild", "alice", "wallet", "admin", "財布調査");
    economy.freeze("guild", "bob", "bank", "admin", "銀行調査");
    economy.unfreeze("guild", "bob", "bank", "admin", "解除");

    expect(economy.getFreezeStatus("guild", "alice")).toEqual({
      wallet: { frozen: true, reason: "財布調査" },
      bank: { frozen: false, reason: null }
    });
    expect(economy.listAdminAuditLogs("guild", { userId: "bob", limit: 1 })).toHaveLength(1);
    expect(economy.listAdminAuditLogs("guild", { userId: "alice" }).map((row) => row.target_user_id)).toEqual(["alice"]);
  });
});
