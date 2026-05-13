import type { ChatInputCommandInteraction, Client } from "discord.js";
import { ChannelType } from "discord.js";
import type { SqliteDatabase } from "../db/database.js";
import type { AdminAuditLogRow, RentalVoiceChannelRow, VoiceRewardSettingsRow } from "../db/rows.js";
import { DomainError } from "../shared/errors.js";
import { parseJsonArray, stringifyJson } from "../shared/json.js";
import { EconomyService, type FreezeTarget } from "../services/economy-service.js";
import { RentalVoiceService } from "../services/rental-voice-service.js";
import { SettingsService } from "../services/settings-service.js";
import type { MaintenanceRunResult } from "./maintenance.js";
import { replyEphemeral, sendLog, type SendableChannel } from "./replies.js";
import { isAdmin } from "./permissions.js";

type MaintenanceRunner = {
  runOnce(now?: Date): Promise<MaintenanceRunResult>;
};

export class CommandHandlers {
  private readonly economy: EconomyService;
  private readonly rentals: RentalVoiceService;
  private readonly settings: SettingsService;

  constructor(
    db: SqliteDatabase,
    private readonly client: Client,
    private readonly options: { adminAllowAll?: boolean; maintenance?: MaintenanceRunner } = {}
  ) {
    this.economy = new EconomyService(db);
    this.rentals = new RentalVoiceService(db);
    this.settings = new SettingsService(db);
  }

  async handle(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.guildId) {
      await replyEphemeral(interaction, "サーバー内でのみ利用できます。");
      return;
    }
    try {
      switch (interaction.commandName) {
        case "balance":
          await this.balance(interaction);
          return;
        case "bank":
          await this.bank(interaction);
          return;
        case "pay":
          await this.pay(interaction);
          return;
        case "history":
          await this.history(interaction);
          return;
        case "vc-rent":
          await this.vcRent(interaction);
          return;
        case "vc-extend":
          await this.vcExtend(interaction);
          return;
        case "vc-delete":
          await this.vcDelete(interaction);
          return;
        case "admin-balance":
          await this.requireAdmin(interaction);
          await this.adminBalance(interaction);
          return;
        case "admin-freeze":
          await this.requireAdmin(interaction);
          await this.adminFreeze(interaction);
          return;
        case "admin-history":
          await this.requireAdmin(interaction);
          await this.adminHistory(interaction);
          return;
        case "admin-vc":
          await this.requireAdmin(interaction);
          await this.adminVc(interaction);
          return;
        case "admin-reward":
          await this.requireAdmin(interaction);
          await this.adminReward(interaction);
          return;
        case "admin-config":
          await this.requireAdmin(interaction);
          await this.adminConfig(interaction);
          return;
        case "admin-maintenance":
          await this.requireAdmin(interaction);
          await this.adminMaintenance(interaction);
          return;
        default:
          await replyEphemeral(interaction, "未対応のコマンドです。");
      }
    } catch (error) {
      const message = error instanceof DomainError ? error.message : "処理中にエラーが発生しました。";
      await replyEphemeral(interaction, message);
    }
  }

  private async balance(interaction: ChatInputCommandInteraction): Promise<void> {
    const balance = this.economy.getBalance(interaction.guildId as string, interaction.user.id);
    await replyEphemeral(interaction, `財布: ${balance.wallet} / 銀行: ${balance.bank}`);
  }

  private async bank(interaction: ChatInputCommandInteraction): Promise<void> {
    const guildId = interaction.guildId as string;
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === "deposit") {
      this.economy.deposit(guildId, interaction.user.id, interaction.options.getInteger("amount", true));
      await replyEphemeral(interaction, "預け入れました。");
      return;
    }
    if (subcommand === "withdraw") {
      this.economy.withdraw(guildId, interaction.user.id, interaction.options.getInteger("amount", true));
      await replyEphemeral(interaction, "引き出しました。");
      return;
    }
    const balance = this.economy.getBalance(guildId, interaction.user.id);
    await replyEphemeral(interaction, `銀行: ${balance.bank}`);
  }

  private async pay(interaction: ChatInputCommandInteraction): Promise<void> {
    const guildId = interaction.guildId as string;
    const target = interaction.options.getUser("user", true);
    const amount = interaction.options.getInteger("amount", true);
    const reason = interaction.options.getString("reason");
    this.economy.pay(guildId, interaction.user.id, target.id, amount, reason);
    await replyEphemeral(interaction, `${target.username} へ ${amount} 送金しました。`);
    await sendLog(await this.getLogChannel(guildId), `${interaction.user.username} が ${target.username} へ送金しました。`);
  }

  private async history(interaction: ChatInputCommandInteraction): Promise<void> {
    const rows = this.economy.listUserTransactions(interaction.guildId as string, interaction.user.id, 10);
    await replyEphemeral(interaction, this.formatTransactions(rows));
  }

  private async vcRent(interaction: ChatInputCommandInteraction): Promise<void> {
    const guild = interaction.guild;
    if (!guild) {
      await replyEphemeral(interaction, "サーバー情報を取得できません。");
      return;
    }
    await interaction.deferReply({ ephemeral: true });
    const guildId = interaction.guildId as string;
    const name = interaction.options.getString("name", true);
    const rental = this.rentals.startCreationPayment(guildId, interaction.user.id, name);
    const settings = this.settings.getRentalVoiceSettings(guildId);
    let activeRentalId: number;
    try {
      const channel = await guild.channels.create({
        name,
        type: ChannelType.GuildVoice,
        parent: settings.category_id ?? undefined
      });
      const activeRental = this.rentals.completeCreation(rental.id, channel.id);
      activeRentalId = activeRental.id;
    } catch {
      this.rentals.failCreationAndRefund(rental.id, this.client.user?.id ?? interaction.user.id, "Discordチャンネル作成失敗");
      await interaction.followUp({ content: "VC作成に失敗したため返金しました。", ephemeral: true });
      return;
    }
    await interaction.followUp({ content: `レンタルVCを作成しました。ID: ${activeRentalId}`, ephemeral: true });
    await sendLog(await this.getLogChannel(guildId), `${interaction.user.username} がレンタルVC「${name}」を作成しました。`);
  }

  private async vcExtend(interaction: ChatInputCommandInteraction): Promise<void> {
    const rental = this.rentals.extend(interaction.options.getInteger("id", true), interaction.user.id);
    await replyEphemeral(interaction, `延長しました。期限: ${rental.expires_at ?? "未設定"}`);
  }

  private async vcDelete(interaction: ChatInputCommandInteraction): Promise<void> {
    const rentalId = interaction.options.getInteger("id", true);
    const rental = this.rentals.getRental(rentalId);
    if (rental.owner_user_id !== interaction.user.id) {
      throw new DomainError("自分のレンタルVCだけ削除できます。", "not_owner");
    }
    this.rentals.markDeleted(rentalId, interaction.user.id, "owner_deleted");
    await this.tryDeleteDiscordChannel(rental.channel_id);
    await replyEphemeral(interaction, "レンタルVCを削除扱いにしました。");
  }

  private async adminBalance(interaction: ChatInputCommandInteraction): Promise<void> {
    const guildId = interaction.guildId as string;
    const mode = interaction.options.getSubcommand() as "grant" | "deduct" | "set";
    const target = interaction.options.getUser("user", true);
    const account = interaction.options.getString("account", true) as "wallet" | "bank";
    const amount = interaction.options.getInteger("amount", true);
    const reason = interaction.options.getString("reason", true);
    this.economy.adminAdjust({
      guildId,
      targetUserId: target.id,
      actorUserId: interaction.user.id,
      amount,
      mode,
      account,
      reason
    });
    await replyEphemeral(interaction, "残高操作を記録しました。");
  }

  private async adminFreeze(interaction: ChatInputCommandInteraction): Promise<void> {
    const guildId = interaction.guildId as string;
    const subcommand = interaction.options.getSubcommand();
    const target = interaction.options.getUser("user", true);
    if (subcommand === "status") {
      const status = this.economy.getFreezeStatus(guildId, target.id);
      await replyEphemeral(
        interaction,
        [
          `対象: ${target.username} (${target.id})`,
          `財布: ${status.wallet.frozen ? "凍結中" : "利用可"}${status.wallet.reason ? ` / 理由: ${status.wallet.reason}` : ""}`,
          `銀行: ${status.bank.frozen ? "凍結中" : "利用可"}${status.bank.reason ? ` / 理由: ${status.bank.reason}` : ""}`
        ].join("\n")
      );
      return;
    }
    const freezeTarget = interaction.options.getString("target", true) as FreezeTarget;
    const reason = interaction.options.getString("reason", true);
    if (subcommand === "freeze") {
      this.economy.freeze(guildId, target.id, freezeTarget, interaction.user.id, reason);
      await replyEphemeral(interaction, "凍結しました。");
    } else {
      this.economy.unfreeze(guildId, target.id, freezeTarget, interaction.user.id, reason);
      await replyEphemeral(interaction, "凍結解除しました。");
    }
  }

  private async adminHistory(interaction: ChatInputCommandInteraction): Promise<void> {
    const guildId = interaction.guildId as string;
    const subcommand = interaction.options.getSubcommand(false);
    const limit = interaction.options.getInteger("limit") ?? 10;
    if (subcommand === "audit") {
      const target = interaction.options.getUser("user");
      const rows = this.economy.listAdminAuditLogs(guildId, { userId: target?.id, limit });
      await replyEphemeral(interaction, this.formatAuditLogs(rows));
      return;
    }
    const target = interaction.options.getUser("user", true);
    const rows = this.economy.listAdminTransactions(guildId, target.id, limit);
    await replyEphemeral(interaction, this.formatTransactions(rows));
  }

  private async adminVc(interaction: ChatInputCommandInteraction): Promise<void> {
    const subcommand = interaction.options.getSubcommand();
    const guildId = interaction.guildId as string;
    if (subcommand === "list") {
      const rows = this.rentals.listRentals(guildId, 20);
      await replyEphemeral(interaction, this.formatRentalList(rows));
      return;
    }
    if (subcommand === "show") {
      const rental = this.rentals.getRentalForGuild(guildId, interaction.options.getInteger("id", true));
      await replyEphemeral(interaction, this.formatRentalDetail(rental));
      return;
    }
    if (subcommand === "extend") {
      const rentalId = interaction.options.getInteger("id", true);
      const reason = interaction.options.getString("reason", true);
      const before = this.rentals.getRentalForGuild(guildId, rentalId);
      const rental = this.rentals.extend(rentalId, interaction.user.id, { allowAdmin: true });
      this.economy.createAdminAudit({
        guildId,
        actorUserId: interaction.user.id,
        action: "admin_vc_extend",
        targetUserId: rental.owner_user_id,
        reason,
        before,
        after: rental,
        details: { rentalVoiceChannelId: rentalId }
      });
      await replyEphemeral(interaction, `延長しました。期限: ${rental.expires_at ?? "未設定"}`);
      return;
    }
    if (subcommand === "owner") {
      const rentalId = interaction.options.getInteger("id", true);
      const target = interaction.options.getUser("user", true);
      const reason = interaction.options.getString("reason", true);
      this.rentals.getRentalForGuild(guildId, rentalId);
      this.rentals.changeOwner(rentalId, interaction.user.id, target.id, reason);
      await replyEphemeral(interaction, "所有者を変更しました。");
      return;
    }
    if (subcommand === "settings") {
      const reason = interaction.options.getString("reason", true);
      const before = this.settings.getRentalVoiceSettings(guildId);
      const patch = {
        price_amount: interaction.options.getInteger("price") ?? undefined,
        duration_minutes: interaction.options.getInteger("duration") ?? undefined,
        extension_price_amount: interaction.options.getInteger("extend-price") ?? undefined,
        extension_duration_minutes: interaction.options.getInteger("extend-duration") ?? undefined,
        delete_when_empty_minutes: interaction.options.getInteger("empty-delete") ?? undefined,
        category_id: this.getCategoryIdOption(interaction, "category") ?? undefined
      };
      this.assertHasPatch(patch, "変更項目を1つ以上指定してください。");
      this.settings.updateRentalVoiceSettings(guildId, patch);
      const after = this.settings.getRentalVoiceSettings(guildId);
      this.economy.createAdminAudit({
        guildId,
        actorUserId: interaction.user.id,
        action: "admin_vc_settings",
        reason,
        before,
        after
      });
      await replyEphemeral(interaction, "レンタルVC設定を更新しました。");
      return;
    }
    const rentalId = interaction.options.getInteger("id", true);
    const reason = interaction.options.getString("reason", true);
    const before = this.rentals.getRentalForGuild(guildId, rentalId);
    this.rentals.markDeleted(rentalId, interaction.user.id, "admin_deleted");
    await this.tryDeleteDiscordChannel(before.channel_id);
    this.economy.createAdminAudit({
      guildId,
      actorUserId: interaction.user.id,
      action: "admin_vc_delete",
      targetUserId: before.owner_user_id,
      reason,
      before,
      after: this.rentals.getRental(rentalId),
      details: { rentalVoiceChannelId: rentalId }
    });
    await replyEphemeral(interaction, "管理者削除として記録しました。");
  }

  private async adminReward(interaction: ChatInputCommandInteraction): Promise<void> {
    const subcommand = interaction.options.getSubcommand(false);
    if (subcommand === "show") {
      const settings = this.settings.getVoiceRewardSettings(interaction.guildId as string);
      await replyEphemeral(interaction, this.formatVoiceRewardSettings(settings));
      return;
    }
    const reason = interaction.options.getString("reason", true);
    const before = this.settings.getVoiceRewardSettings(interaction.guildId as string);
    const patch = {
      interval_minutes: interaction.options.getInteger("interval") ?? undefined,
      reward_amount: interaction.options.getInteger("amount") ?? undefined,
      cap_amount: interaction.options.getInteger("daily-cap") ?? undefined
    };
    this.assertHasPatch(patch, "変更項目を1つ以上指定してください。");
    this.settings.updateVoiceRewardSettings(interaction.guildId as string, patch);
    const after = this.settings.getVoiceRewardSettings(interaction.guildId as string);
    this.economy.createAdminAudit({
      guildId: interaction.guildId as string,
      actorUserId: interaction.user.id,
      action: "admin_reward_config",
      reason,
      before,
      after
    });
    await replyEphemeral(interaction, "VC報酬設定を更新しました。");
  }

  private async adminMaintenance(interaction: ChatInputCommandInteraction): Promise<void> {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand !== "run") {
      await replyEphemeral(interaction, "未対応のメンテナンス操作です。");
      return;
    }
    const maintenance = this.options.maintenance;
    if (!maintenance) {
      throw new DomainError("メンテナンス実行環境が設定されていません。", "maintenance_unavailable");
    }
    const reason = interaction.options.getString("reason", true);
    await interaction.deferReply({ ephemeral: true });
    const result = await maintenance.runOnce();
    this.economy.createAdminAudit({
      guildId: interaction.guildId as string,
      actorUserId: interaction.user.id,
      action: "admin_maintenance_run",
      reason,
      details: result
    });
    await replyEphemeral(
      interaction,
      [
        "メンテナンス処理を実行しました。",
        `期限切れVC削除: ${result.expiredRentals}`,
        `無人VC削除: ${result.emptyRentals}`,
        `VC報酬チェック対象セッション: ${result.voiceRewardSessions}`
      ].join("\n")
    );
  }

  private async adminConfig(interaction: ChatInputCommandInteraction): Promise<void> {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === "currency") {
      const reason = interaction.options.getString("reason", true);
      const before = this.settings.getGuildSettings(interaction.guildId as string);
      this.settings.updateGuildSettings(interaction.guildId as string, {
        currency_name: interaction.options.getString("name", true)
      });
      const after = this.settings.getGuildSettings(interaction.guildId as string);
      this.economy.createAdminAudit({
        guildId: interaction.guildId as string,
        actorUserId: interaction.user.id,
        action: "admin_config_currency",
        reason,
        before,
        after
      });
      await replyEphemeral(interaction, "通貨名を更新しました。");
      return;
    }
    if (subcommand === "log-channel") {
      const reason = interaction.options.getString("reason", true);
      const before = this.settings.getGuildSettings(interaction.guildId as string);
      this.settings.updateGuildSettings(interaction.guildId as string, {
        log_channel_id: interaction.options.getChannel("channel", true).id
      });
      const after = this.settings.getGuildSettings(interaction.guildId as string);
      this.economy.createAdminAudit({
        guildId: interaction.guildId as string,
        actorUserId: interaction.user.id,
        action: "admin_config_log_channel",
        reason,
        before,
        after
      });
      await replyEphemeral(interaction, "ログチャンネルを更新しました。");
      return;
    }
    if (subcommand === "admin-roles") {
      const reason = interaction.options.getString("reason", true);
      const roles = interaction.options
        .getString("roles", true)
        .split(",")
        .map((role) => role.trim())
        .filter(Boolean);
      if (roles.length === 0 || roles.some((roleId) => !this.isSnowflake(roleId))) {
        throw new DomainError("管理者ロールIDは17から20桁のSnowflake IDをカンマ区切りで指定してください。", "invalid_admin_role_ids");
      }
      const before = this.settings.getGuildSettings(interaction.guildId as string);
      this.settings.updateGuildSettings(interaction.guildId as string, {
        admin_role_ids_json: stringifyJson(roles)
      });
      const after = this.settings.getGuildSettings(interaction.guildId as string);
      this.economy.createAdminAudit({
        guildId: interaction.guildId as string,
        actorUserId: interaction.user.id,
        action: "admin_config_admin_roles",
        reason,
        before,
        after
      });
      await replyEphemeral(interaction, "管理者ロールを更新しました。");
      return;
    }
    const settings = this.settings.getGuildSettings(interaction.guildId as string);
    const adminRoleIds = parseJsonArray(settings.admin_role_ids_json);
    await replyEphemeral(
      interaction,
      [
        `APP: ${settings.app_name}`,
        `BOT: ${settings.bot_display_name}`,
        `通貨: ${settings.currency_name}`,
        `ログチャンネル: ${settings.log_channel_id ?? "未設定"}`,
        `管理者ロール: ${this.formatIdList(adminRoleIds, "未設定")}`,
        `ADMIN_ALLOW_ALL: ${this.options.adminAllowAll ? "有効" : "無効"}`
      ].join("\n")
    );
  }

  private async requireAdmin(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!isAdmin(interaction, this.settings, this.options)) {
      throw new DomainError("権限不足です。管理者ロールまたは管理者権限が必要です。", "permission_denied");
    }
  }

  private async getLogChannel(guildId: string): Promise<SendableChannel | null> {
    const logChannelId = this.settings.getGuildSettings(guildId).log_channel_id;
    if (!logChannelId) return null;
    const channel = await this.client.channels.fetch(logChannelId);
    if (channel && "send" in channel && typeof channel.send === "function") {
      return channel as SendableChannel;
    }
    return null;
  }

  private async tryDeleteDiscordChannel(channelId: string | null): Promise<void> {
    if (!channelId) return;
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (channel?.isDMBased()) return;
      await channel?.delete();
    } catch {
      // Discord API失敗はDB上の rental_voice_events/admin_audit_logs を正として残す。
    }
  }

  private formatTransactions(rows: Array<{ id: number; type: string; amount: number; created_at: string }>): string {
    if (rows.length === 0) return "履歴はありません。";
    return rows.map((row) => `#${row.id} ${row.type} ${row.amount} (${row.created_at})`).join("\n");
  }

  private formatAuditLogs(rows: AdminAuditLogRow[]): string {
    if (rows.length === 0) return "監査ログはありません。";
    return this.truncateMessage(
      rows
        .map((row) =>
          [
            `#${row.id} ${row.action} (${row.created_at})`,
            `actor: ${row.actor_user_id}${row.target_user_id ? ` / target: ${row.target_user_id}` : ""}`,
            `reason: ${row.reason}`,
            `before: ${this.compactJson(row.before_json)}`,
            `after: ${this.compactJson(row.after_json)}`,
            `details: ${this.compactJson(row.details_json)}`
          ].join("\n")
        )
        .join("\n\n")
    );
  }

  private formatRentalList(rows: RentalVoiceChannelRow[]): string {
    if (rows.length === 0) return "レンタルVCはありません。";
    return this.truncateMessage(
      rows
        .map(
          (row) =>
            `#${row.id} ${row.name} / owner: ${row.owner_user_id} / channel: ${row.channel_id ?? "未作成"} / status: ${
              row.status
            } / expires: ${row.expires_at ?? "未設定"} / emptySince: ${row.last_empty_at ?? "なし"}`
        )
        .join("\n")
    );
  }

  private formatRentalDetail(row: RentalVoiceChannelRow): string {
    return [
      `ID: ${row.id}`,
      `名前: ${row.name}`,
      `所有者: ${row.owner_user_id}`,
      `DiscordチャンネルID: ${row.channel_id ?? "未作成"}`,
      `期限: ${row.expires_at ?? "未設定"}`,
      `ステータス: ${row.status}`,
      `無人判定時刻: ${row.last_empty_at ?? "なし"}`,
      `作成支払い方式: ${row.purchase_mode}`,
      `開始: ${row.started_at ?? "未開始"}`,
      `作成取引ID: ${row.created_transaction_id ?? "なし"}`
    ].join("\n");
  }

  private formatVoiceRewardSettings(settings: VoiceRewardSettingsRow): string {
    return [
      `間隔: ${settings.interval_minutes}分`,
      `報酬額: ${settings.reward_amount}`,
      `日次上限: ${settings.cap_amount}`,
      `上限単位: ${settings.cap_window}`,
      `対象VC: ${this.formatIdList(parseJsonArray(settings.eligible_channel_ids_json), "全VC")}`,
      `除外VC: ${this.formatIdList(parseJsonArray(settings.excluded_channel_ids_json), "なし")}`,
      `対象ロール: ${this.formatIdList(parseJsonArray(settings.eligible_role_ids_json), "全ロール")}`,
      `除外ロール: ${this.formatIdList(parseJsonArray(settings.excluded_role_ids_json), "なし")}`
    ].join("\n");
  }

  private compactJson(json: string): string {
    try {
      return this.truncateText(JSON.stringify(this.sanitizeJsonValue(JSON.parse(json) as unknown)), 240);
    } catch {
      return this.truncateText(json, 240);
    }
  }

  private sanitizeJsonValue(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.sanitizeJsonValue(item));
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, item]) => [
          key,
          /token|secret|password|authorization|credential/i.test(key) ? "[redacted]" : this.sanitizeJsonValue(item)
        ])
      );
    }
    return value;
  }

  private formatIdList(ids: string[], emptyText: string): string {
    return ids.length > 0 ? ids.join(", ") : emptyText;
  }

  private truncateMessage(message: string): string {
    return this.truncateText(message, 1900);
  }

  private truncateText(message: string, maxLength: number): string {
    if (message.length <= maxLength) return message;
    return `${message.slice(0, Math.max(0, maxLength - 3))}...`;
  }

  private assertHasPatch(patch: Record<string, unknown>, message: string): void {
    if (!Object.values(patch).some((value) => value !== undefined)) {
      throw new DomainError(message, "empty_settings_patch");
    }
  }

  private getCategoryIdOption(interaction: ChatInputCommandInteraction, name: string): string | null {
    const channel = interaction.options.getChannel(name, false);
    if (!channel) return null;
    if (channel.type !== ChannelType.GuildCategory) {
      throw new DomainError("カテゴリチャンネルだけ指定できます。", "invalid_category_channel");
    }
    return channel.id;
  }

  private isSnowflake(value: string): boolean {
    return /^\d{17,20}$/.test(value);
  }
}
