import type { SqliteDatabase } from "../db/database.js";
import type { AdminAuditLogRow, BankAccountRow, TransactionRow, WalletRow } from "../db/rows.js";
import { DomainError, assertPositiveAmount } from "../shared/errors.js";
import { stringifyJson } from "../shared/json.js";
import { nowIso } from "../shared/time.js";
import { SettingsService } from "./settings-service.js";

export type FreezeTarget = "wallet" | "bank" | "all";

export interface Balance {
  wallet: number;
  bank: number;
  walletFrozen: boolean;
  bankFrozen: boolean;
}

export interface FreezeStatus {
  wallet: {
    frozen: boolean;
    reason: string | null;
  };
  bank: {
    frozen: boolean;
    reason: string | null;
  };
}

export interface AdminAdjustInput {
  guildId: string;
  targetUserId: string;
  actorUserId: string;
  amount: number;
  mode: "grant" | "deduct" | "set";
  account: "wallet" | "bank";
  reason: string;
}

export class EconomyService {
  private readonly settings: SettingsService;

  constructor(private readonly db: SqliteDatabase) {
    this.settings = new SettingsService(db);
  }

  ensureAccounts(guildId: string, userId: string): void {
    const now = nowIso();
    this.db
      .prepare(
        "INSERT OR IGNORE INTO wallets (guild_id, user_id, balance, created_at, updated_at) VALUES (?, ?, 0, ?, ?)"
      )
      .run(guildId, userId, now, now);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO bank_accounts (guild_id, user_id, balance, created_at, updated_at) VALUES (?, ?, 0, ?, ?)"
      )
      .run(guildId, userId, now, now);
  }

  getWallet(guildId: string, userId: string): WalletRow {
    this.ensureAccounts(guildId, userId);
    return this.db
      .prepare("SELECT * FROM wallets WHERE guild_id = ? AND user_id = ?")
      .get(guildId, userId) as WalletRow;
  }

  getBank(guildId: string, userId: string): BankAccountRow {
    this.ensureAccounts(guildId, userId);
    return this.db
      .prepare("SELECT * FROM bank_accounts WHERE guild_id = ? AND user_id = ?")
      .get(guildId, userId) as BankAccountRow;
  }

  getBalance(guildId: string, userId: string): Balance {
    const wallet = this.getWallet(guildId, userId);
    const bank = this.getBank(guildId, userId);
    return {
      wallet: wallet.balance,
      bank: bank.balance,
      walletFrozen: wallet.is_frozen === 1,
      bankFrozen: bank.is_frozen === 1
    };
  }

  getFreezeStatus(guildId: string, userId: string): FreezeStatus {
    const wallet = this.getWallet(guildId, userId);
    const bank = this.getBank(guildId, userId);
    return {
      wallet: {
        frozen: wallet.is_frozen === 1,
        reason: wallet.freeze_reason
      },
      bank: {
        frozen: bank.is_frozen === 1,
        reason: bank.freeze_reason
      }
    };
  }

  adminAdjust(input: AdminAdjustInput): number {
    if (input.mode === "set") {
      if (!Number.isInteger(input.amount) || input.amount < 0) {
        throw new DomainError("金額は0以上の整数で指定してください。", "invalid_amount");
      }
    } else {
      assertPositiveAmount(input.amount);
    }
    this.requireReason(input.reason);
    const fn = this.db.transaction(() => {
      this.ensureAccounts(input.guildId, input.targetUserId);
      const table = input.account === "wallet" ? "wallets" : "bank_accounts";
      const deltaColumn = input.account === "wallet" ? "wallet_delta" : "bank_delta";
      const before = this.getAccountRow(table, input.guildId, input.targetUserId);
      const nextBalance =
        input.mode === "set"
          ? input.amount
          : input.mode === "grant"
            ? before.balance + input.amount
            : before.balance - input.amount;
      if (nextBalance < 0) {
        throw new DomainError("残高不足です。", "insufficient_funds");
      }
      this.db
        .prepare(`UPDATE ${table} SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?`)
        .run(nextBalance, nowIso(), input.guildId, input.targetUserId);
      const type =
        input.mode === "grant" ? "admin_grant" : input.mode === "deduct" ? "admin_deduct" : "admin_set";
      this.createTransaction({
        guildId: input.guildId,
        type,
        fromUserId: input.mode === "deduct" ? input.targetUserId : null,
        toUserId: input.mode === "grant" || input.mode === "set" ? input.targetUserId : null,
        walletDelta: deltaColumn === "wallet_delta" ? nextBalance - before.balance : 0,
        bankDelta: deltaColumn === "bank_delta" ? nextBalance - before.balance : 0,
        amount: input.amount,
        reason: input.reason,
        actorUserId: input.actorUserId,
        source: "admin_command"
      });
      return this.createAdminAudit({
        guildId: input.guildId,
        actorUserId: input.actorUserId,
        action: type,
        targetUserId: input.targetUserId,
        reason: input.reason,
        before,
        after: { ...before, balance: nextBalance }
      });
    });
    return fn();
  }

  pay(guildId: string, fromUserId: string, toUserId: string, amount: number, reason: string | null): void {
    assertPositiveAmount(amount);
    if (fromUserId === toUserId) {
      throw new DomainError("自分自身には送金できません。", "self_transfer");
    }
    const fn = this.db.transaction(() => {
      this.ensureAccounts(guildId, fromUserId);
      this.ensureAccounts(guildId, toUserId);
      this.assertWalletUsable(guildId, fromUserId);
      this.assertWalletUsable(guildId, toUserId);
      const from = this.getWallet(guildId, fromUserId);
      const to = this.getWallet(guildId, toUserId);
      if (from.balance < amount) {
        throw new DomainError("残高不足です。", "insufficient_funds");
      }
      const now = nowIso();
      this.db
        .prepare("UPDATE wallets SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(from.balance - amount, now, guildId, fromUserId);
      this.db
        .prepare("UPDATE wallets SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(to.balance + amount, now, guildId, toUserId);
      this.createTransaction({
        guildId,
        type: "transfer",
        fromUserId,
        toUserId,
        walletDelta: amount,
        bankDelta: 0,
        amount,
        reason,
        actorUserId: fromUserId,
        source: "user_command"
      });
    });
    fn();
  }

  deposit(guildId: string, userId: string, amount: number): void {
    assertPositiveAmount(amount);
    const fn = this.db.transaction(() => {
      this.assertWalletUsable(guildId, userId);
      this.assertBankUsable(guildId, userId);
      const wallet = this.getWallet(guildId, userId);
      const bank = this.getBank(guildId, userId);
      if (wallet.balance < amount) {
        throw new DomainError("残高不足です。", "insufficient_funds");
      }
      const now = nowIso();
      this.db
        .prepare("UPDATE wallets SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(wallet.balance - amount, now, guildId, userId);
      this.db
        .prepare("UPDATE bank_accounts SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(bank.balance + amount, now, guildId, userId);
      this.createTransaction({
        guildId,
        type: "bank_deposit",
        fromUserId: userId,
        toUserId: userId,
        walletDelta: -amount,
        bankDelta: amount,
        amount,
        reason: "銀行預入",
        actorUserId: userId,
        source: "user_command"
      });
    });
    fn();
  }

  withdraw(guildId: string, userId: string, amount: number): void {
    assertPositiveAmount(amount);
    const fn = this.db.transaction(() => {
      this.assertWalletUsable(guildId, userId);
      this.assertBankUsable(guildId, userId);
      const wallet = this.getWallet(guildId, userId);
      const bank = this.getBank(guildId, userId);
      if (bank.balance < amount) {
        throw new DomainError("銀行残高不足です。", "insufficient_funds");
      }
      const now = nowIso();
      this.db
        .prepare("UPDATE wallets SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(wallet.balance + amount, now, guildId, userId);
      this.db
        .prepare("UPDATE bank_accounts SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(bank.balance - amount, now, guildId, userId);
      this.createTransaction({
        guildId,
        type: "bank_withdraw",
        fromUserId: userId,
        toUserId: userId,
        walletDelta: amount,
        bankDelta: -amount,
        amount,
        reason: "銀行引出",
        actorUserId: userId,
        source: "user_command"
      });
    });
    fn();
  }

  freeze(guildId: string, targetUserId: string, target: FreezeTarget, actorUserId: string, reason: string): number {
    this.requireReason(reason);
    const fn = this.db.transaction(() => {
      this.ensureAccounts(guildId, targetUserId);
      const before = this.getBalance(guildId, targetUserId);
      const now = nowIso();
      if (target === "wallet" || target === "all") {
        this.db
          .prepare("UPDATE wallets SET is_frozen = 1, freeze_reason = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
          .run(reason, now, guildId, targetUserId);
      }
      if (target === "bank" || target === "all") {
        this.db
          .prepare(
            "UPDATE bank_accounts SET is_frozen = 1, freeze_reason = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?"
          )
          .run(reason, now, guildId, targetUserId);
      }
      this.db
        .prepare(
          `INSERT INTO account_freezes (guild_id, user_id, target, reason, frozen_by, frozen_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(guildId, targetUserId, target, reason, actorUserId, now);
      return this.createAdminAudit({
        guildId,
        actorUserId,
        action: "admin_freeze",
        targetUserId,
        reason,
        before,
        after: this.getBalance(guildId, targetUserId)
      });
    });
    return fn();
  }

  unfreeze(guildId: string, targetUserId: string, target: FreezeTarget, actorUserId: string, reason: string): number {
    this.requireReason(reason);
    const fn = this.db.transaction(() => {
      this.ensureAccounts(guildId, targetUserId);
      const before = this.getBalance(guildId, targetUserId);
      const now = nowIso();
      if (target === "wallet" || target === "all") {
        this.db
          .prepare("UPDATE wallets SET is_frozen = 0, freeze_reason = NULL, updated_at = ? WHERE guild_id = ? AND user_id = ?")
          .run(now, guildId, targetUserId);
      }
      if (target === "bank" || target === "all") {
        this.db
          .prepare(
            "UPDATE bank_accounts SET is_frozen = 0, freeze_reason = NULL, updated_at = ? WHERE guild_id = ? AND user_id = ?"
          )
          .run(now, guildId, targetUserId);
      }
      this.db
        .prepare(
          `UPDATE account_freezes
           SET unfrozen_by = ?, unfrozen_at = ?
           WHERE guild_id = ? AND user_id = ? AND unfrozen_at IS NULL
             AND (? = 'all' OR target = ?)`
        )
        .run(actorUserId, now, guildId, targetUserId, target, target);
      return this.createAdminAudit({
        guildId,
        actorUserId,
        action: "admin_unfreeze",
        targetUserId,
        reason,
        before,
        after: this.getBalance(guildId, targetUserId)
      });
    });
    return fn();
  }

  listUserTransactions(guildId: string, userId: string, limit = 20): TransactionRow[] {
    return this.db
      .prepare(
        `SELECT * FROM transactions
         WHERE guild_id = ? AND (from_user_id = ? OR to_user_id = ?)
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(guildId, userId, userId, limit) as TransactionRow[];
  }

  listAdminTransactions(guildId: string, targetUserId: string, limit = 50): TransactionRow[] {
    const safeLimit = this.clampLimit(limit);
    return this.db
      .prepare(
        `SELECT * FROM transactions
         WHERE guild_id = ? AND (from_user_id = ? OR to_user_id = ?)
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(guildId, targetUserId, targetUserId, safeLimit) as TransactionRow[];
  }

  listAdminAuditLogs(
    guildId: string,
    options: { userId?: string | null; limit?: number } = {}
  ): AdminAuditLogRow[] {
    const safeLimit = this.clampLimit(options.limit ?? 20);
    if (options.userId) {
      return this.db
        .prepare(
          `SELECT * FROM admin_audit_logs
           WHERE guild_id = ? AND (actor_user_id = ? OR target_user_id = ?)
           ORDER BY id DESC
           LIMIT ?`
        )
        .all(guildId, options.userId, options.userId, safeLimit) as AdminAuditLogRow[];
    }
    return this.db
      .prepare(
        `SELECT * FROM admin_audit_logs
         WHERE guild_id = ?
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(guildId, safeLimit) as AdminAuditLogRow[];
  }

  createTransaction(input: {
    guildId: string;
    type: string;
    fromUserId: string | null;
    toUserId: string | null;
    walletDelta: number;
    bankDelta: number;
    amount: number;
    reason: string | null;
    actorUserId: string;
    source: string;
    relatedEntityType?: string | null;
    relatedEntityId?: string | null;
  }): number {
    const result = this.db
      .prepare(
        `INSERT INTO transactions (
          guild_id, type, from_user_id, to_user_id, wallet_delta, bank_delta,
          amount, currency_name_snapshot, reason, actor_user_id, source,
          related_entity_type, related_entity_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.guildId,
        input.type,
        input.fromUserId,
        input.toUserId,
        input.walletDelta,
        input.bankDelta,
        input.amount,
        this.settings.getCurrencyName(input.guildId),
        input.reason,
        input.actorUserId,
        input.source,
        input.relatedEntityType ?? null,
        input.relatedEntityId ?? null,
        nowIso()
      );
    return Number(result.lastInsertRowid);
  }

  createAdminAudit(input: {
    guildId: string;
    actorUserId: string;
    action: string;
    targetUserId?: string | null;
    reason: string;
    before?: unknown;
    after?: unknown;
    details?: unknown;
    discordChannelId?: string | null;
    discordMessageId?: string | null;
  }): number {
    const result = this.db
      .prepare(
        `INSERT INTO admin_audit_logs (
          guild_id, actor_user_id, action, target_user_id, reason,
          before_json, after_json, details_json, discord_channel_id, discord_message_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.guildId,
        input.actorUserId,
        input.action,
        input.targetUserId ?? null,
        input.reason,
        stringifyJson(input.before ?? {}),
        stringifyJson(input.after ?? {}),
        stringifyJson(input.details ?? {}),
        input.discordChannelId ?? null,
        input.discordMessageId ?? null,
        nowIso()
      );
    return Number(result.lastInsertRowid);
  }

  attachAdminAuditDiscordLog(
    auditLogId: number,
    result: { channelId: string | null; messageId: string | null; error?: string | null }
  ): void {
    const row = this.db.prepare("SELECT details_json FROM admin_audit_logs WHERE id = ?").get(auditLogId) as
      | { details_json: string }
      | undefined;
    if (!row) return;
    const details = parseDetails(row.details_json);
    const nextDetails = result.error
      ? { ...details, discordLog: { status: "failed", error: result.error } }
      : result.messageId
        ? { ...details, discordLog: { status: "sent" } }
        : { ...details, discordLog: { status: "not_configured" } };
    this.db
      .prepare(
        `UPDATE admin_audit_logs
         SET discord_channel_id = ?, discord_message_id = ?, details_json = ?
         WHERE id = ?`
      )
      .run(result.channelId, result.messageId, stringifyJson(nextDetails), auditLogId);
  }

  assertWalletUsable(guildId: string, userId: string): void {
    const wallet = this.getWallet(guildId, userId);
    if (wallet.is_frozen === 1) {
      throw new DomainError("凍結中のため、この操作はできません。", "frozen");
    }
  }

  assertBankUsable(guildId: string, userId: string): void {
    const bank = this.getBank(guildId, userId);
    if (bank.is_frozen === 1) {
      throw new DomainError("銀行口座が凍結中のため、この操作はできません。", "frozen");
    }
  }

  private getAccountRow(table: string, guildId: string, userId: string): WalletRow | BankAccountRow {
    return this.db.prepare(`SELECT * FROM ${table} WHERE guild_id = ? AND user_id = ?`).get(guildId, userId) as
      | WalletRow
      | BankAccountRow;
  }

  private requireReason(reason: string): void {
    if (!reason.trim()) {
      throw new DomainError("管理者操作には理由が必要です。", "reason_required");
    }
  }

  private clampLimit(limit: number): number {
    if (!Number.isInteger(limit)) return 20;
    return Math.max(1, Math.min(limit, 50));
  }
}

function parseDetails(json: string): Record<string, unknown> {
  try {
    const value = JSON.parse(json) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // 既存DBの想定外detailsでも、監査ログ更新自体は継続する。
  }
  return {};
}
