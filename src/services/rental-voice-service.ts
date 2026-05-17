import type { SqliteDatabase } from "../db/database.js";
import type { RentalVoiceChannelRow } from "../db/rows.js";
import { DomainError } from "../shared/errors.js";
import { stringifyJson } from "../shared/json.js";
import { nowIso } from "../shared/time.js";
import { EconomyService } from "./economy-service.js";
import { SettingsService } from "./settings-service.js";

export class RentalVoiceService {
  private readonly settings: SettingsService;
  private readonly economy: EconomyService;

  constructor(private readonly db: SqliteDatabase) {
    this.settings = new SettingsService(db);
    this.economy = new EconomyService(db);
  }

  startCreationPayment(guildId: string, ownerUserId: string, name: string): RentalVoiceChannelRow {
    const settings = this.settings.getRentalVoiceSettings(guildId);
    if (settings.purchase_mode !== "create_payment") {
      throw new DomainError("初回実装では作成時支払い方式のみ利用できます。", "unsupported_purchase_mode");
    }
    const fn = this.db.transaction(() => {
      this.economy.assertWalletUsable(guildId, ownerUserId);
      const wallet = this.economy.getWallet(guildId, ownerUserId);
      if (wallet.balance < settings.price_amount) {
        throw new DomainError("残高不足です。", "insufficient_funds");
      }
      const now = nowIso();
      this.db
        .prepare("UPDATE wallets SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(wallet.balance - settings.price_amount, now, guildId, ownerUserId);
      const transactionId = this.economy.createTransaction({
        guildId,
        type: "rental_voice_purchase",
        fromUserId: ownerUserId,
        toUserId: null,
        walletDelta: -settings.price_amount,
        bankDelta: 0,
        amount: settings.price_amount,
        reason: "レンタルVC作成",
        actorUserId: ownerUserId,
        source: "user_command",
        relatedEntityType: "rental_voice_channel",
        relatedEntityId: null
      });
      const result = this.db
        .prepare(
          `INSERT INTO rental_voice_channels (
            guild_id, owner_user_id, name, purchase_mode, status,
            created_transaction_id, created_at, updated_at
          ) VALUES (?, ?, ?, 'create_payment', 'payment_created', ?, ?, ?)`
        )
        .run(guildId, ownerUserId, name, transactionId, now, now);
      const rentalId = Number(result.lastInsertRowid);
      this.db
        .prepare(
          `UPDATE transactions
           SET related_entity_id = ?
           WHERE id = ?`
        )
        .run(String(rentalId), transactionId);
      this.createEvent(guildId, rentalId, "payment_created", ownerUserId, ownerUserId, { price: settings.price_amount });
      return this.getRental(rentalId);
    });
    return fn();
  }

  completeCreation(rentalVoiceChannelId: number, channelId: string, startedAt = new Date()): RentalVoiceChannelRow {
    const rental = this.getRental(rentalVoiceChannelId);
    if (rental.status !== "payment_created") {
      throw new DomainError("支払い直後のレンタルVCだけ作成完了できます。", "invalid_rental_status");
    }
    const settings = this.settings.getRentalVoiceSettings(rental.guild_id);
    const start = startedAt.toISOString();
    const expiresAt = new Date(startedAt.getTime() + settings.duration_minutes * 60_000).toISOString();
    this.db
      .prepare(
        `UPDATE rental_voice_channels
         SET channel_id = ?, started_at = ?, expires_at = ?, status = 'active', updated_at = ?
         WHERE id = ?`
      )
      .run(channelId, start, expiresAt, nowIso(), rentalVoiceChannelId);
    this.createEvent(rental.guild_id, rentalVoiceChannelId, "channel_created", rental.owner_user_id, rental.owner_user_id, {
      channelId,
      expiresAt
    });
    return this.getRental(rentalVoiceChannelId);
  }

  failCreationAndRefund(rentalVoiceChannelId: number, actorUserId: string, reason: string): void {
    const rental = this.getRental(rentalVoiceChannelId);
    if (rental.status !== "payment_created") {
      throw new DomainError("返金できる状態ではありません。", "invalid_rental_status");
    }
    const transaction = this.db
      .prepare("SELECT amount FROM transactions WHERE id = ?")
      .get(rental.created_transaction_id) as { amount: number } | undefined;
    if (!transaction) {
      throw new DomainError("作成時支払い取引が見つかりません。", "missing_transaction");
    }
    const fn = this.db.transaction(() => {
      const wallet = this.economy.getWallet(rental.guild_id, rental.owner_user_id);
      this.db
        .prepare("UPDATE wallets SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
        .run(wallet.balance + transaction.amount, nowIso(), rental.guild_id, rental.owner_user_id);
      this.economy.createTransaction({
        guildId: rental.guild_id,
        type: "refund",
        fromUserId: null,
        toUserId: rental.owner_user_id,
        walletDelta: transaction.amount,
        bankDelta: 0,
        amount: transaction.amount,
        reason,
        actorUserId,
        source: "discord_api_failure",
        relatedEntityType: "rental_voice_channel",
        relatedEntityId: String(rental.id)
      });
      this.db
        .prepare("UPDATE rental_voice_channels SET status = 'channel_create_failed', updated_at = ? WHERE id = ?")
        .run(nowIso(), rental.id);
      this.createEvent(rental.guild_id, rental.id, "refund_created", actorUserId, rental.owner_user_id, { reason });
    });
    fn();
  }

  extend(
    rentalVoiceChannelId: number,
    actorUserId: string,
    options: { allowAdmin?: boolean; chargeOwner?: boolean; reason?: string } = {}
  ): RentalVoiceChannelRow {
    const rental = this.getRental(rentalVoiceChannelId);
    if (rental.status !== "active" || !rental.expires_at) {
      throw new DomainError("有効なレンタルVCだけ延長できます。", "invalid_rental_status");
    }
    if (!options.allowAdmin && rental.owner_user_id !== actorUserId) {
      throw new DomainError("自分のレンタルVCだけ延長できます。", "not_owner");
    }
    const settings = this.settings.getRentalVoiceSettings(rental.guild_id);
    const fn = this.db.transaction(() => {
      const chargeOwner = options.chargeOwner ?? true;
      if (chargeOwner) {
        this.economy.assertWalletUsable(rental.guild_id, rental.owner_user_id);
        const wallet = this.economy.getWallet(rental.guild_id, rental.owner_user_id);
        if (wallet.balance < settings.extension_price_amount) {
          throw new DomainError("残高不足です。", "insufficient_funds");
        }
        this.db
          .prepare("UPDATE wallets SET balance = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?")
          .run(wallet.balance - settings.extension_price_amount, nowIso(), rental.guild_id, rental.owner_user_id);
        this.economy.createTransaction({
          guildId: rental.guild_id,
          type: "rental_voice_extend",
          fromUserId: rental.owner_user_id,
          toUserId: null,
          walletDelta: -settings.extension_price_amount,
          bankDelta: 0,
          amount: settings.extension_price_amount,
          reason: options.reason ?? "レンタルVC延長",
          actorUserId,
          source: options.allowAdmin ? "admin_command" : "user_command",
          relatedEntityType: "rental_voice_channel",
          relatedEntityId: String(rental.id)
        });
      }
      const expiresAt = new Date(
        new Date(rental.expires_at as string).getTime() + settings.extension_duration_minutes * 60_000
      ).toISOString();
      this.db
        .prepare("UPDATE rental_voice_channels SET expires_at = ?, updated_at = ? WHERE id = ?")
        .run(expiresAt, nowIso(), rental.id);
      this.createEvent(rental.guild_id, rental.id, "extended", actorUserId, rental.owner_user_id, {
        expiresAt,
        charged: chargeOwner,
        price: chargeOwner ? settings.extension_price_amount : 0,
        reason: options.reason ?? null
      });
    });
    fn();
    return this.getRental(rental.id);
  }

  markDeleted(rentalVoiceChannelId: number, actorUserId: string, type: "owner_deleted" | "admin_deleted" | "expired" | "empty_deleted"): void {
    const rental = this.getRental(rentalVoiceChannelId);
    if (rental.status !== "active") {
      throw new DomainError("有効なレンタルVCだけ削除できます。", "invalid_rental_status");
    }
    this.db
      .prepare("UPDATE rental_voice_channels SET status = ?, updated_at = ? WHERE id = ?")
      .run(type, nowIso(), rental.id);
    this.createEvent(rental.guild_id, rental.id, type, actorUserId, rental.owner_user_id, {});
  }

  recordDiscordDeletionSuccess(rentalVoiceChannelId: number, actorUserId: string, channelId: string): void {
    const rental = this.getRental(rentalVoiceChannelId);
    this.db
      .prepare("UPDATE rental_voice_channels SET channel_id = NULL, updated_at = ? WHERE id = ?")
      .run(nowIso(), rental.id);
    this.createEvent(rental.guild_id, rental.id, "discord_delete_succeeded", actorUserId, rental.owner_user_id, { channelId });
  }

  recordDiscordDeletionFailure(rentalVoiceChannelId: number, actorUserId: string, reason: string): void {
    const rental = this.getRental(rentalVoiceChannelId);
    this.createEvent(rental.guild_id, rental.id, "discord_delete_failed", actorUserId, rental.owner_user_id, {
      channelId: rental.channel_id,
      reason: reason.slice(0, 200)
    });
  }

  changeOwner(
    rentalVoiceChannelId: number,
    actorUserId: string,
    newOwnerUserId: string,
    reason: string
  ): RentalVoiceChannelRow & { auditLogId: number } {
    const rental = this.getRental(rentalVoiceChannelId);
    this.db
      .prepare("UPDATE rental_voice_channels SET owner_user_id = ?, updated_at = ? WHERE id = ?")
      .run(newOwnerUserId, nowIso(), rental.id);
    const auditLogId = this.economy.createAdminAudit({
      guildId: rental.guild_id,
      actorUserId,
      action: "admin_vc_owner_change",
      targetUserId: newOwnerUserId,
      reason,
      before: { ownerUserId: rental.owner_user_id },
      after: { ownerUserId: newOwnerUserId },
      details: { rentalVoiceChannelId }
    });
    this.createEvent(rental.guild_id, rental.id, "owner_changed", actorUserId, newOwnerUserId, {
      beforeOwnerUserId: rental.owner_user_id,
      afterOwnerUserId: newOwnerUserId
    });
    return { ...this.getRental(rental.id), auditLogId };
  }

  markEmptySince(rentalVoiceChannelId: number, emptySince: Date | null): void {
    this.db
      .prepare("UPDATE rental_voice_channels SET last_empty_at = ?, updated_at = ? WHERE id = ?")
      .run(emptySince?.toISOString() ?? null, nowIso(), rentalVoiceChannelId);
  }

  syncChannelEmptiness(guildId: string, channelId: string, nonBotMemberCount: number, checkedAt = new Date()): RentalVoiceChannelRow | null {
    const rental = this.getActiveRentalByChannel(guildId, channelId);
    if (!rental) return null;
    if (nonBotMemberCount === 0 && !rental.last_empty_at) {
      this.markEmptySince(rental.id, checkedAt);
      return this.getRental(rental.id);
    }
    if (nonBotMemberCount > 0 && rental.last_empty_at) {
      this.markEmptySince(rental.id, null);
      return this.getRental(rental.id);
    }
    return rental;
  }

  deleteExpired(now = new Date()): number {
    const rows = this.listExpired(now);
    for (const row of rows) {
      this.markDeleted(row.id, "system", "expired");
    }
    return rows.length;
  }

  deleteEmpty(now = new Date()): number {
    const rows = this.listEmpty(now);
    for (const row of rows) {
      this.markDeleted(row.id, "system", "empty_deleted");
    }
    return rows.length;
  }

  listExpired(now = new Date()): RentalVoiceChannelRow[] {
    return this.db
      .prepare("SELECT * FROM rental_voice_channels WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?")
      .all(now.toISOString()) as RentalVoiceChannelRow[];
  }

  listEmpty(now = new Date()): RentalVoiceChannelRow[] {
    return this.db
      .prepare(
        `SELECT c.*
         FROM rental_voice_channels c
         JOIN rental_voice_settings s ON s.guild_id = c.guild_id
         WHERE c.status = 'active'
           AND c.last_empty_at IS NOT NULL
           AND datetime(c.last_empty_at, '+' || s.delete_when_empty_minutes || ' minutes') <= datetime(?)`
      )
      .all(now.toISOString()) as RentalVoiceChannelRow[];
  }

  listPendingDiscordDeletion(): RentalVoiceChannelRow[] {
    return this.db
      .prepare(
        `SELECT *
         FROM rental_voice_channels
         WHERE channel_id IS NOT NULL
           AND status IN ('owner_deleted', 'admin_deleted', 'expired', 'empty_deleted')
         ORDER BY updated_at ASC, id ASC`
      )
      .all() as RentalVoiceChannelRow[];
  }

  listRentals(guildId: string, limit = 20): RentalVoiceChannelRow[] {
    const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(limit, 50)) : 20;
    return this.db
      .prepare(
        `SELECT *
         FROM rental_voice_channels
         WHERE guild_id = ?
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(guildId, safeLimit) as RentalVoiceChannelRow[];
  }

  getRental(id: number): RentalVoiceChannelRow {
    const row = this.db.prepare("SELECT * FROM rental_voice_channels WHERE id = ?").get(id) as
      | RentalVoiceChannelRow
      | undefined;
    if (!row) {
      throw new DomainError("レンタルVCが見つかりません。", "rental_not_found");
    }
    return row;
  }

  getRentalForGuild(guildId: string, id: number): RentalVoiceChannelRow {
    const rental = this.getRental(id);
    if (rental.guild_id !== guildId) {
      throw new DomainError("レンタルVCが見つかりません。", "rental_not_found");
    }
    return rental;
  }

  getActiveRentalByChannel(guildId: string, channelId: string): RentalVoiceChannelRow | null {
    const row = this.db
      .prepare("SELECT * FROM rental_voice_channels WHERE guild_id = ? AND channel_id = ? AND status = 'active'")
      .get(guildId, channelId) as RentalVoiceChannelRow | undefined;
    return row ?? null;
  }

  private createEvent(
    guildId: string,
    rentalVoiceChannelId: number,
    type: string,
    actorUserId: string,
    targetUserId: string | null,
    details: unknown
  ): void {
    this.db
      .prepare(
        `INSERT INTO rental_voice_events (
          guild_id, rental_voice_channel_id, type, actor_user_id,
          target_user_id, details_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(guildId, rentalVoiceChannelId, type, actorUserId, targetUserId, stringifyJson(details), nowIso());
  }
}
