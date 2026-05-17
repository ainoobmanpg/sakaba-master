import type { ChatInputCommandInteraction, Client, PermissionsBitField, Role, User } from "discord.js";
import { ChannelType, MessageFlags, PermissionFlagsBits } from "discord.js";
import type { SqliteDatabase } from "../db/database.js";
import type { AdminAuditLogRow, RentalVoiceChannelRow, TransactionRow, VoiceRewardSettingsRow } from "../db/rows.js";
import { DomainError } from "../shared/errors.js";
import { parseJsonArray, stringifyJson } from "../shared/json.js";
import { EconomyService, type FreezeTarget } from "../services/economy-service.js";
import { RentalVoiceService } from "../services/rental-voice-service.js";
import { SettingsService } from "../services/settings-service.js";
import type { MaintenanceRunResult } from "./maintenance.js";
import { replyEphemeral, sendLog, type SendableChannel, type SendLogResult } from "./replies.js";
import { isAdmin } from "./permissions.js";

type MaintenanceRunner = {
  runOnce(now?: Date): Promise<MaintenanceRunResult>;
};

interface ResolvedLogChannel {
  id: string;
  guildId?: string | null;
  send?: unknown;
  permissionsFor?: (userId: string) => PermissionsBitField | { has(permission: bigint): boolean } | null;
}

interface ResolvedGuildChannel {
  id: string;
  type?: ChannelType;
  guildId?: string | null;
}

const TRANSACTION_TYPE_LABELS: Record<string, string> = {
  transfer: "送金",
  bank_deposit: "銀行預け入れ",
  bank_withdraw: "銀行引き出し",
  admin_grant: "残高付与",
  admin_deduct: "残高減算",
  admin_set: "残高上書き",
  voice_reward: "VC報酬",
  rental_voice_purchase: "レンタルVC作成支払い",
  rental_voice_extend: "レンタルVC延長支払い",
  refund: "返金",
  compensation: "補填",
  migration_import: "移行取り込み",
  freeze_adjustment: "凍結調整"
};

const ADMIN_ACTION_LABELS: Record<string, string> = {
  ...TRANSACTION_TYPE_LABELS,
  admin_freeze: "凍結",
  admin_unfreeze: "凍結解除",
  admin_vc_extend: "レンタルVC管理者延長",
  admin_vc_owner_change: "レンタルVC所有者変更",
  admin_vc_settings: "レンタルVC設定変更",
  admin_vc_delete: "レンタルVC管理者削除",
  admin_reward_config: "VC報酬設定変更",
  admin_maintenance_run: "メンテナンス手動実行",
  admin_config_currency: "通貨名変更",
  admin_config_log_channel: "ログチャンネル設定",
  admin_config_admin_roles: "管理者ロール設定"
};

const RENTAL_STATUS_LABELS: Record<string, string> = {
  payment_created: "支払い済み・作成準備中",
  active: "利用中",
  channel_create_failed: "チャンネル作成失敗",
  owner_deleted: "所有者による削除",
  admin_deleted: "管理者による削除",
  expired: "期限切れ",
  empty_deleted: "無人による削除",
  ended: "終了",
  reward_calculated: "報酬計算済み"
};

const RENTAL_EVENT_LABELS: Record<string, string> = {
  payment_created: "支払い記録",
  channel_created: "チャンネル作成",
  refund_created: "返金",
  extended: "延長",
  owner_deleted: "所有者による削除",
  admin_deleted: "管理者による削除",
  expired: "期限切れ",
  empty_deleted: "無人による削除",
  owner_changed: "所有者変更",
  discord_delete_succeeded: "Discordチャンネル削除成功",
  discord_delete_failed: "Discordチャンネル削除失敗"
};

const PURCHASE_MODE_LABELS: Record<string, string> = {
  create_payment: "作成時支払い"
};

const CAP_WINDOW_LABELS: Record<string, string> = {
  daily: "1日ごと"
};

const DISPLAY_KEY_LABELS: Record<string, string> = {
  id: "ID",
  guild_id: "サーバーID",
  user_id: "ユーザーID",
  owner_user_id: "所有者",
  ownerUserId: "所有者",
  actor_user_id: "実行者ID",
  target_user_id: "対象者ID",
  beforeOwnerUserId: "変更前の所有者",
  afterOwnerUserId: "変更後の所有者",
  rentalVoiceChannelId: "レンタルVC番号",
  channel_id: "チャンネル",
  channelId: "チャンネル",
  name: "名前",
  purchase_mode: "支払い方式",
  started_at: "開始日時",
  expires_at: "期限",
  expiresAt: "期限",
  last_empty_at: "無人になった時刻",
  status: "状態",
  type: "種別",
  action: "操作",
  created_transaction_id: "作成取引番号",
  created_at: "作成日時",
  updated_at: "更新日時",
  wallet: "財布残高",
  bank: "銀行残高",
  balance: "残高",
  is_frozen: "凍結中",
  freeze_reason: "凍結理由",
  walletFrozen: "財布凍結中",
  bankFrozen: "銀行凍結中",
  price: "価格",
  price_amount: "作成価格",
  duration_minutes: "利用時間(分)",
  extension_price_amount: "延長価格",
  extension_duration_minutes: "延長時間(分)",
  delete_when_empty_minutes: "無人削除まで(分)",
  category_id: "カテゴリID",
  interval_minutes: "間隔(分)",
  reward_amount: "報酬額",
  cap_amount: "日次上限",
  cap_window: "上限単位",
  eligible_channel_ids_json: "対象VC",
  excluded_channel_ids_json: "除外VC",
  eligible_role_ids_json: "対象ロール",
  excluded_role_ids_json: "除外ロール",
  reason: "理由",
  expiredRentals: "期限切れVC削除数",
  emptyRentals: "無人VC削除数",
  voiceRewardSessions: "VC報酬チェック対象セッション数",
  discordLog: "Discordログ",
  error: "エラー"
};

const DISPLAY_VALUE_LABELS: Record<string, string> = {
  wallet: "財布",
  bank: "銀行",
  all: "全体",
  user_command: "ユーザーコマンド",
  admin_command: "管理者コマンド",
  discord_api_failure: "Discord連携失敗",
  rental_voice_channel: "レンタルVC",
  voice_reward_session: "VC報酬セッション",
  sent: "送信済み",
  failed: "送信失敗",
  not_configured: "未設定"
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
    await this.notifyPayee(target, `${interaction.user.username} から ${amount}${this.settings.getCurrencyName(guildId)} を受け取りました。`);
    await sendLog(await this.getLogChannel(guildId), `${interaction.user.username} が ${target.username} へ送金しました。`);
  }

  private async history(interaction: ChatInputCommandInteraction): Promise<void> {
    const rows = this.economy.listUserTransactions(interaction.guildId as string, interaction.user.id, 10);
    await replyEphemeral(interaction, this.formatTransactions(rows, interaction.user.id));
  }

  private async vcRent(interaction: ChatInputCommandInteraction): Promise<void> {
    const guild = interaction.guild;
    if (!guild) {
      await replyEphemeral(interaction, "サーバー情報を取得できません。");
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId as string;
    const name = interaction.options.getString("name", true);
    const rental = this.rentals.startCreationPayment(guildId, interaction.user.id, name);
    const settings = this.settings.getRentalVoiceSettings(guildId);
    let activeRentalId: number;
    try {
      const channel = await guild.channels.create({
        name,
        type: ChannelType.GuildVoice,
        parent: settings.category_id ?? undefined,
        permissionOverwrites: [
          {
            id: interaction.user.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.Speak,
              PermissionFlagsBits.Stream,
              PermissionFlagsBits.UseVAD
            ]
          }
        ]
      });
      const activeRental = this.rentals.completeCreation(rental.id, channel.id);
      activeRentalId = activeRental.id;
    } catch {
      this.rentals.failCreationAndRefund(rental.id, this.client.user?.id ?? interaction.user.id, "Discordチャンネル作成失敗");
      await interaction.followUp({ content: "VC作成に失敗したため返金しました。", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.followUp({ content: `レンタルVCを作成しました。VC番号: #${activeRentalId}`, flags: MessageFlags.Ephemeral });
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
    await this.tryDeleteRentalDiscordChannel(rentalId, rental.channel_id, interaction.user.id);
    await replyEphemeral(interaction, "レンタルVCを削除扱いにしました。");
  }

  private async adminBalance(interaction: ChatInputCommandInteraction): Promise<void> {
    const guildId = interaction.guildId as string;
    const mode = interaction.options.getSubcommand() as "grant" | "deduct" | "set";
    const target = interaction.options.getUser("user", true);
    const account = interaction.options.getString("account", true) as "wallet" | "bank";
    const amount = interaction.options.getInteger("amount", true);
    const reason = interaction.options.getString("reason", true);
    const auditLogId = this.economy.adminAdjust({
      guildId,
      targetUserId: target.id,
      actorUserId: interaction.user.id,
      amount,
      mode,
      account,
      reason
    });
    await this.replyAndAttachAdminAuditLog(
      interaction,
      "残高操作を記録しました。",
      auditLogId,
      guildId,
      `${interaction.user.username} が ${target.username} の残高を操作しました。`
    );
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
      const auditLogId = this.economy.freeze(guildId, target.id, freezeTarget, interaction.user.id, reason);
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "凍結しました。",
        auditLogId,
        guildId,
        `${interaction.user.username} が ${target.username} を凍結しました。`
      );
    } else {
      const auditLogId = this.economy.unfreeze(guildId, target.id, freezeTarget, interaction.user.id, reason);
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "凍結解除しました。",
        auditLogId,
        guildId,
        `${interaction.user.username} が ${target.username} の凍結を解除しました。`
      );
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
    await replyEphemeral(interaction, this.formatTransactions(rows, target.id));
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
    if (subcommand === "settings-show") {
      const settings = this.settings.getRentalVoiceSettings(guildId);
      await replyEphemeral(interaction, await this.formatRentalVoiceSettings(settings));
      return;
    }
    if (subcommand === "extend") {
      const rentalId = interaction.options.getInteger("id", true);
      const reason = interaction.options.getString("reason", true);
      const before = this.rentals.getRentalForGuild(guildId, rentalId);
      const rental = this.rentals.extend(rentalId, interaction.user.id, {
        allowAdmin: true,
        chargeOwner: false,
        reason
      });
      const auditLogId = this.economy.createAdminAudit({
        guildId,
        actorUserId: interaction.user.id,
        action: "admin_vc_extend",
        targetUserId: rental.owner_user_id,
        reason,
        before,
        after: rental,
        details: { rentalVoiceChannelId: rentalId, charged: false }
      });
      await this.replyAndAttachAdminAuditLog(
        interaction,
        `延長しました。期限: ${rental.expires_at ?? "未設定"}`,
        auditLogId,
        guildId,
        `${interaction.user.username} がレンタルVC #${rentalId} を延長しました。`
      );
      return;
    }
    if (subcommand === "owner") {
      const rentalId = interaction.options.getInteger("id", true);
      const target = interaction.options.getUser("user", true);
      const reason = interaction.options.getString("reason", true);
      this.rentals.getRentalForGuild(guildId, rentalId);
      const rental = this.rentals.changeOwner(rentalId, interaction.user.id, target.id, reason);
      const auditLogId = rental.auditLogId;
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "所有者を変更しました。",
        auditLogId,
        guildId,
        `${interaction.user.username} がレンタルVC #${rentalId} の所有者を変更しました。`
      );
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
      const auditLogId = this.economy.createAdminAudit({
        guildId,
        actorUserId: interaction.user.id,
        action: "admin_vc_settings",
        reason,
        before,
        after
      });
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "レンタルVC設定を更新しました。",
        auditLogId,
        guildId,
        `${interaction.user.username} がレンタルVC設定を更新しました。`
      );
      return;
    }
    if (subcommand === "settings-clear") {
      const reason = interaction.options.getString("reason", true);
      const field = interaction.options.getString("field", true);
      if (field !== "category") {
        throw new DomainError("解除できるレンタルVC設定は category だけです。", "invalid_rental_voice_clear_field");
      }
      const before = this.settings.getRentalVoiceSettings(guildId);
      this.settings.updateRentalVoiceSettings(guildId, { category_id: null });
      const after = this.settings.getRentalVoiceSettings(guildId);
      const auditLogId = this.economy.createAdminAudit({
        guildId,
        actorUserId: interaction.user.id,
        action: "admin_vc_settings",
        reason,
        before,
        after
      });
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "レンタルVC作成カテゴリを解除しました。",
        auditLogId,
        guildId,
        `${interaction.user.username} がレンタルVC作成カテゴリを解除しました。`
      );
      return;
    }
    const rentalId = interaction.options.getInteger("id", true);
    const reason = interaction.options.getString("reason", true);
    const before = this.rentals.getRentalForGuild(guildId, rentalId);
    this.rentals.markDeleted(rentalId, interaction.user.id, "admin_deleted");
    await this.tryDeleteRentalDiscordChannel(rentalId, before.channel_id, interaction.user.id);
    const auditLogId = this.economy.createAdminAudit({
      guildId,
      actorUserId: interaction.user.id,
      action: "admin_vc_delete",
      targetUserId: before.owner_user_id,
      reason,
      before,
      after: this.rentals.getRental(rentalId),
      details: { rentalVoiceChannelId: rentalId }
    });
    await this.replyAndAttachAdminAuditLog(
      interaction,
      "管理者削除として記録しました。",
      auditLogId,
      guildId,
      `${interaction.user.username} がレンタルVC #${rentalId} を管理者削除しました。`
    );
  }

  private async adminReward(interaction: ChatInputCommandInteraction): Promise<void> {
    const subcommand = interaction.options.getSubcommand(false);
    if (subcommand === "show") {
      const settings = this.settings.getVoiceRewardSettings(interaction.guildId as string);
      await replyEphemeral(interaction, this.formatVoiceRewardSettings(settings));
      return;
    }
    if (subcommand === "clear") {
      await this.adminRewardClear(interaction);
      return;
    }
    const reason = interaction.options.getString("reason", true);
    const before = this.settings.getVoiceRewardSettings(interaction.guildId as string);
    const patch = {
      interval_minutes: interaction.options.getInteger("interval") ?? undefined,
      reward_amount: interaction.options.getInteger("amount") ?? undefined,
      cap_amount: interaction.options.getInteger("daily-cap") ?? undefined,
      eligible_channel_ids_json: this.getSelectedChannelIdsJson(interaction, ["eligible-vc1", "eligible-vc2", "eligible-vc3"]),
      excluded_channel_ids_json: this.getSelectedChannelIdsJson(interaction, ["excluded-vc1", "excluded-vc2", "excluded-vc3"]),
      eligible_role_ids_json: this.getSelectedRoleIdsJson(interaction, ["eligible-role1", "eligible-role2", "eligible-role3"], false),
      excluded_role_ids_json: this.getSelectedRoleIdsJson(interaction, ["excluded-role1", "excluded-role2", "excluded-role3"], false)
    };
    this.assertHasPatch(patch, "変更項目を1つ以上指定してください。");
    this.settings.updateVoiceRewardSettings(interaction.guildId as string, patch);
    const after = this.settings.getVoiceRewardSettings(interaction.guildId as string);
    const auditLogId = this.economy.createAdminAudit({
      guildId: interaction.guildId as string,
      actorUserId: interaction.user.id,
      action: "admin_reward_config",
      reason,
      before,
      after
    });
    await this.replyAndAttachAdminAuditLog(
      interaction,
      "VC報酬設定を更新しました。",
      auditLogId,
      interaction.guildId as string,
      `${interaction.user.username} がVC報酬設定を更新しました。`
    );
  }

  private async adminRewardClear(interaction: ChatInputCommandInteraction): Promise<void> {
    const field = interaction.options.getString("field", true);
    const reason = interaction.options.getString("reason", true);
    const guildId = interaction.guildId as string;
    const before = this.settings.getVoiceRewardSettings(guildId);
    const patch = this.voiceRewardClearPatch(field);
    this.settings.updateVoiceRewardSettings(guildId, patch);
    const after = this.settings.getVoiceRewardSettings(guildId);
    const auditLogId = this.economy.createAdminAudit({
      guildId,
      actorUserId: interaction.user.id,
      action: "admin_reward_config",
      reason,
      before,
      after,
      details: { clearedField: field }
    });
    await this.replyAndAttachAdminAuditLog(
      interaction,
      "VC報酬の対象/除外設定を解除しました。",
      auditLogId,
      guildId,
      `${interaction.user.username} がVC報酬の対象/除外設定を解除しました。`
    );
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
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await maintenance.runOnce();
    const auditLogId = this.economy.createAdminAudit({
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
    await this.attachAdminAuditLog(auditLogId, interaction.guildId as string, `${interaction.user.username} がメンテナンス処理を手動実行しました。`);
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
      const auditLogId = this.economy.createAdminAudit({
        guildId: interaction.guildId as string,
        actorUserId: interaction.user.id,
        action: "admin_config_currency",
        reason,
        before,
        after
      });
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "通貨名を更新しました。",
        auditLogId,
        interaction.guildId as string,
        `${interaction.user.username} が通貨名を更新しました。`
      );
      return;
    }
    if (subcommand === "log-channel") {
      const reason = interaction.options.getString("reason", true);
      const before = this.settings.getGuildSettings(interaction.guildId as string);
      const channel = interaction.options.getChannel("channel", true);
      this.assertLogChannelSendable(channel, interaction);
      this.settings.updateGuildSettings(interaction.guildId as string, {
        log_channel_id: channel.id
      });
      const after = this.settings.getGuildSettings(interaction.guildId as string);
      const auditLogId = this.economy.createAdminAudit({
        guildId: interaction.guildId as string,
        actorUserId: interaction.user.id,
        action: "admin_config_log_channel",
        reason,
        before,
        after
      });
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "ログチャンネルを更新しました。",
        auditLogId,
        interaction.guildId as string,
        `${interaction.user.username} がログチャンネルを更新しました。`
      );
      return;
    }
    if (subcommand === "admin-roles") {
      const reason = interaction.options.getString("reason", true);
      const roles = this.getSelectedRoleIds(interaction);
      const before = this.settings.getGuildSettings(interaction.guildId as string);
      this.settings.updateGuildSettings(interaction.guildId as string, {
        admin_role_ids_json: stringifyJson(roles)
      });
      const after = this.settings.getGuildSettings(interaction.guildId as string);
      const auditLogId = this.economy.createAdminAudit({
        guildId: interaction.guildId as string,
        actorUserId: interaction.user.id,
        action: "admin_config_admin_roles",
        reason,
        before,
        after
      });
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "管理者ロールを更新しました。",
        auditLogId,
        interaction.guildId as string,
        `${interaction.user.username} が管理者ロールを更新しました。`
      );
      return;
    }
    if (subcommand === "admin-roles-clear") {
      const reason = interaction.options.getString("reason", true);
      const before = this.settings.getGuildSettings(interaction.guildId as string);
      this.settings.updateGuildSettings(interaction.guildId as string, {
        admin_role_ids_json: stringifyJson([])
      });
      const after = this.settings.getGuildSettings(interaction.guildId as string);
      const auditLogId = this.economy.createAdminAudit({
        guildId: interaction.guildId as string,
        actorUserId: interaction.user.id,
        action: "admin_config_admin_roles",
        reason,
        before,
        after
      });
      await this.replyAndAttachAdminAuditLog(
        interaction,
        "管理者ロールを空に戻しました。",
        auditLogId,
        interaction.guildId as string,
        `${interaction.user.username} が管理者ロール設定を空に戻しました。`
      );
      return;
    }
    const settings = this.settings.getGuildSettings(interaction.guildId as string);
    const adminRoleIds = parseJsonArray(settings.admin_role_ids_json);
    await replyEphemeral(
      interaction,
      [
        `アプリ名: ${settings.app_name}`,
        `表示名: ${settings.bot_display_name}`,
        `通貨: ${settings.currency_name}`,
        `ログチャンネル: ${settings.log_channel_id ?? "未設定"}`,
        `管理者ロール: ${this.formatIdList(adminRoleIds, "未設定")}`,
        `一時管理モード: ${this.options.adminAllowAll ? "有効" : "無効"}`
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
    const channel = await this.client.channels.fetch(logChannelId).catch(() => null);
    if (channel && "send" in channel && typeof channel.send === "function") {
      return channel as SendableChannel;
    }
    return null;
  }

  private async attachAdminAuditLog(auditLogId: number, guildId: string, content: string): Promise<void> {
    const logChannelId = this.settings.getGuildSettings(guildId).log_channel_id;
    if (!logChannelId) {
      this.economy.attachAdminAuditDiscordLog(auditLogId, { channelId: null, messageId: null, error: null });
      return;
    }
    const channel = await this.client.channels.fetch(logChannelId).catch((error: unknown) => {
      this.economy.attachAdminAuditDiscordLog(auditLogId, {
        channelId: logChannelId,
        messageId: null,
        error: this.formatDiscordError(error, "Discordログチャンネルを取得できませんでした。")
      });
      return null;
    });
    if (!channel) return;
    if (!("send" in channel) || typeof channel.send !== "function") {
      this.economy.attachAdminAuditDiscordLog(auditLogId, {
        channelId: logChannelId,
        messageId: null,
        error: "Discordログチャンネルへ送信できません。"
      });
      return;
    }
    const result = await sendLog(channel as SendableChannel, content);
    this.economy.attachAdminAuditDiscordLog(auditLogId, this.toAuditLogResult(result));
  }

  private async replyAndAttachAdminAuditLog(
    interaction: ChatInputCommandInteraction,
    replyContent: string,
    auditLogId: number,
    guildId: string,
    logContent: string
  ): Promise<void> {
    await replyEphemeral(interaction, replyContent);
    await this.attachAdminAuditLog(auditLogId, guildId, logContent);
  }

  private toAuditLogResult(result: SendLogResult): { channelId: string | null; messageId: string | null; error?: string | null } {
    return {
      channelId: result.channelId,
      messageId: result.messageId,
      error: result.status === "failed" ? (result.error ?? "Discordログ送信に失敗しました。") : null
    };
  }

  private async notifyPayee(target: User, content: string): Promise<void> {
    const send = (target as User & { send?: (message: string) => Promise<unknown> }).send;
    if (typeof send !== "function") return;
    try {
      await send.call(target, content);
    } catch {
      // 受取人のDM拒否や一時エラーでは、送金DB処理をロールバックしない。
    }
  }

  private async tryDeleteRentalDiscordChannel(rentalVoiceChannelId: number, channelId: string | null, actorUserId: string): Promise<void> {
    if (!channelId) return;
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (channel?.isDMBased()) {
        this.rentals.recordDiscordDeletionFailure(rentalVoiceChannelId, actorUserId, "DMチャンネルは削除対象外です。");
        return;
      }
      if (channel) {
        await channel.delete();
      }
      this.rentals.recordDiscordDeletionSuccess(rentalVoiceChannelId, actorUserId, channelId);
    } catch (error) {
      this.rentals.recordDiscordDeletionFailure(rentalVoiceChannelId, actorUserId, this.formatDeletionError(error));
    }
  }

  private formatTransactions(rows: TransactionRow[], perspectiveUserId?: string): string {
    if (rows.length === 0) return "履歴はありません。";
    return this.truncateMessage(
      rows
        .map((row) => {
          const direction = perspectiveUserId ? ` / 方向: ${this.formatTransactionDirection(row, perspectiveUserId)}` : "";
          const deltas = this.formatTransactionDeltas(row, perspectiveUserId);
          const users = ` / 送金元: ${row.from_user_id ?? "なし"} / 送金先: ${row.to_user_id ?? "なし"}`;
          const source = ` / 実行元: ${this.formatSource(row.source)}`;
          const related = row.related_entity_type
            ? ` / 関連: ${row.related_entity_type}${row.related_entity_id ? `#${row.related_entity_id}` : ""}`
            : "";
          return `取引番号 #${row.id}: ${this.formatTransactionType(row.type)}${direction} / 金額: ${row.amount}${
            row.currency_name_snapshot
          } / ${deltas}${users}${source}${related} / 日時: ${row.created_at}`;
        })
        .join("\n")
    );
  }

  private formatTransactionDirection(row: TransactionRow, perspectiveUserId: string): string {
    if (row.from_user_id === perspectiveUserId && row.to_user_id === perspectiveUserId) return "自分内の移動";
    if (row.to_user_id === perspectiveUserId) return "入金";
    if (row.from_user_id === perspectiveUserId) return "出金";
    return "関連";
  }

  private formatTransactionDeltas(row: TransactionRow, perspectiveUserId?: string): string {
    const walletDelta =
      row.type === "transfer" && perspectiveUserId && row.from_user_id === perspectiveUserId
        ? -row.amount
        : row.type === "transfer" && perspectiveUserId && row.to_user_id === perspectiveUserId
          ? row.amount
          : row.wallet_delta;
    return `財布差分: ${this.formatSignedAmount(walletDelta)} / 銀行差分: ${this.formatSignedAmount(row.bank_delta)}`;
  }

  private formatSignedAmount(amount: number): string {
    if (amount > 0) return `+${amount}`;
    return String(amount);
  }

  private formatAuditLogs(rows: AdminAuditLogRow[]): string {
    if (rows.length === 0) return "監査ログはありません。";
    return this.truncateMessage(
      rows
        .map((row) =>
          [
            `操作番号 #${row.id}: ${this.formatAdminAction(row.action)} / 日時: ${row.created_at}`,
            `実行者: ${row.actor_user_id}${row.target_user_id ? ` / 対象者: ${row.target_user_id}` : ""}`,
            `理由: ${row.reason}`,
            `変更前: ${this.compactJson(row.before_json)}`,
            `変更後: ${this.compactJson(row.after_json)}`,
            `詳細: ${this.compactJson(row.details_json)}`,
            `Discordログ: ${this.formatDiscordLogLink(row)}`
          ].join("\n")
        )
        .join("\n\n")
    );
  }

  private formatDiscordLogLink(row: AdminAuditLogRow): string {
    if (row.discord_channel_id && row.discord_message_id) {
      return `${row.discord_channel_id}/${row.discord_message_id}`;
    }
    const details = this.parseJsonObject(row.details_json);
    const discordLog = details.discordLog;
    if (discordLog && typeof discordLog === "object" && "status" in discordLog && discordLog.status === "failed") {
      return "送信失敗";
    }
    return "未記録";
  }

  private formatRentalList(rows: RentalVoiceChannelRow[]): string {
    if (rows.length === 0) return "レンタルVCはありません。";
    return this.truncateMessage(
      rows
        .map(
          (row) =>
            `VC番号 #${row.id}: ${row.name} / 所有者: ${row.owner_user_id} / チャンネル: ${
              row.channel_id ?? "未作成"
            } / 状態: ${this.formatRentalStatus(row.status)} / 期限: ${
              row.expires_at ?? "未設定"
            } / 無人になった時刻: ${row.last_empty_at ?? "なし"}`
        )
        .join("\n")
    );
  }

  private formatRentalDetail(row: RentalVoiceChannelRow): string {
    return [
      `VC番号: #${row.id}`,
      `名前: ${row.name}`,
      `所有者: ${row.owner_user_id}`,
      `Discordチャンネル: ${row.channel_id ?? "未作成"}`,
      `期限: ${row.expires_at ?? "未設定"}`,
      `状態: ${this.formatRentalStatus(row.status)}`,
      `無人になった時刻: ${row.last_empty_at ?? "なし"}`,
      `作成支払い方式: ${this.formatPurchaseMode(row.purchase_mode)}`,
      `開始: ${row.started_at ?? "未開始"}`,
      `作成取引番号: ${row.created_transaction_id ? `#${row.created_transaction_id}` : "なし"}`
    ].join("\n");
  }

  private async formatRentalVoiceSettings(settings: ReturnType<SettingsService["getRentalVoiceSettings"]>): Promise<string> {
    const category = await this.formatRentalCategory(settings.category_id);
    return [
      `作成価格: ${settings.price_amount}`,
      `利用時間: ${settings.duration_minutes}分`,
      `延長価格: ${settings.extension_price_amount}`,
      `延長時間: ${settings.extension_duration_minutes}分`,
      `無人削除まで: ${settings.delete_when_empty_minutes}分`,
      `作成カテゴリ: ${category}`
    ].join("\n");
  }

  private async formatRentalCategory(categoryId: string | null): Promise<string> {
    if (!categoryId) return "未設定";
    const channel = await this.client.channels.fetch(categoryId).catch(() => null);
    if (!channel || channel.type !== ChannelType.GuildCategory) {
      return `${categoryId}（取得できません。削除済みまたは権限不足の可能性があります）`;
    }
    return categoryId;
  }

  private formatVoiceRewardSettings(settings: VoiceRewardSettingsRow): string {
    return [
      `間隔: ${settings.interval_minutes}分`,
      `報酬額: ${settings.reward_amount}`,
      `日次上限: ${settings.cap_amount}`,
      `上限単位: ${this.formatCapWindow(settings.cap_window)}`,
      `対象VC: ${this.formatIdList(parseJsonArray(settings.eligible_channel_ids_json), "全VC")}`,
      `除外VC: ${this.formatIdList(parseJsonArray(settings.excluded_channel_ids_json), "なし")}`,
      `対象ロール: ${this.formatIdList(parseJsonArray(settings.eligible_role_ids_json), "全ロール")}`,
      `除外ロール: ${this.formatIdList(parseJsonArray(settings.excluded_role_ids_json), "なし")}`
    ].join("\n");
  }

  private compactJson(json: string): string {
    try {
      const value = this.localizeJsonValue(this.sanitizeJsonValue(JSON.parse(json) as unknown));
      if (this.isEmptyObject(value)) return "なし";
      return this.truncateText(JSON.stringify(value), 240);
    } catch {
      return this.truncateText(json, 240);
    }
  }

  private parseJsonObject(json: string): Record<string, unknown> {
    try {
      const value = JSON.parse(json) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    } catch {
      return {};
    }
    return {};
  }

  private formatTransactionType(type: string): string {
    return this.labelWithCode(TRANSACTION_TYPE_LABELS[type] ?? "未登録の取引", type);
  }

  private formatAdminAction(action: string): string {
    return this.labelWithCode(ADMIN_ACTION_LABELS[action] ?? "未登録の管理操作", action);
  }

  private formatRentalStatus(status: string): string {
    return this.labelWithCode(RENTAL_STATUS_LABELS[status] ?? "未登録の状態", status);
  }

  private formatRentalEvent(type: string): string {
    return this.labelWithCode(RENTAL_EVENT_LABELS[type] ?? "未登録のVC履歴", type);
  }

  private formatPurchaseMode(mode: string): string {
    return this.labelWithCode(PURCHASE_MODE_LABELS[mode] ?? "未登録の支払い方式", mode);
  }

  private formatCapWindow(capWindow: string): string {
    return this.labelWithCode(CAP_WINDOW_LABELS[capWindow] ?? "未登録の上限単位", capWindow);
  }

  private formatSource(source: string): string {
    return this.labelWithCode(DISPLAY_VALUE_LABELS[source] ?? "未登録の実行元", source);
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

  private localizeJsonValue(value: unknown, key?: string): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.localizeJsonValue(item));
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([entryKey, item]) => [
          DISPLAY_KEY_LABELS[entryKey] ?? entryKey,
          this.localizeJsonValue(item, entryKey)
        ])
      );
    }
    if (typeof value === "string") {
      if (key === "type") return TRANSACTION_TYPE_LABELS[value] ? this.formatTransactionType(value) : this.formatRentalEvent(value);
      if (key === "action") return this.formatAdminAction(value);
      if (key === "status") return this.formatRentalStatus(value);
      if (key === "purchase_mode") return this.formatPurchaseMode(value);
      if (key === "cap_window") return this.formatCapWindow(value);
      return (
        DISPLAY_VALUE_LABELS[value] ??
        (TRANSACTION_TYPE_LABELS[value] ? this.formatTransactionType(value) : undefined) ??
        (ADMIN_ACTION_LABELS[value] ? this.formatAdminAction(value) : undefined) ??
        (RENTAL_STATUS_LABELS[value] ? this.formatRentalStatus(value) : undefined) ??
        (RENTAL_EVENT_LABELS[value] ? this.formatRentalEvent(value) : undefined) ??
        (PURCHASE_MODE_LABELS[value] ? this.formatPurchaseMode(value) : undefined) ??
        (CAP_WINDOW_LABELS[value] ? this.formatCapWindow(value) : undefined) ??
        value
      );
    }
    if (typeof value === "boolean") {
      return value ? "はい" : "いいえ";
    }
    if (typeof value === "number" && key === "is_frozen") {
      return value === 1 ? "はい" : "いいえ";
    }
    return value;
  }

  private labelWithCode(label: string, code: string): string {
    return `${label}（${code}）`;
  }

  private formatIdList(ids: string[], emptyText: string): string {
    return ids.length > 0 ? ids.join(", ") : emptyText;
  }

  private isEmptyObject(value: unknown): boolean {
    return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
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

  private getSelectedChannelIdsJson(interaction: ChatInputCommandInteraction, names: string[]): string | undefined {
    const channels = names
      .map((name) => interaction.options.getChannel(name, false) as ResolvedGuildChannel | null)
      .filter((channel): channel is ResolvedGuildChannel => Boolean(channel));
    if (channels.length === 0) return undefined;
    const invalidType = channels.find(
      (channel) => channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice
    );
    if (invalidType) {
      throw new DomainError("VC報酬の対象/除外にはボイスチャンネルだけ指定できます。", "invalid_voice_reward_channel");
    }
    const invalidGuildChannel = channels.find((channel) => channel.guildId && channel.guildId !== interaction.guildId);
    if (invalidGuildChannel) {
      throw new DomainError("このサーバーのチャンネルだけ指定できます。", "invalid_voice_reward_channel_guild");
    }
    return stringifyJson([...new Set(channels.map((channel) => channel.id))]);
  }

  private getSelectedRoleIds(interaction: ChatInputCommandInteraction): string[] {
    const roles = this.getSelectedRoles(interaction, ["role1", "role2", "role3", "role4", "role5"], true);
    const ids = [...new Set(roles.map((role) => role.id))];
    if (ids.length === 0) {
      throw new DomainError("管理者ロールを1つ以上選択してください。", "invalid_admin_role_ids");
    }
    return ids;
  }

  private getSelectedRoleIdsJson(interaction: ChatInputCommandInteraction, names: string[], requireFirst: boolean): string | undefined {
    const roles = this.getSelectedRoles(interaction, names, requireFirst);
    if (roles.length === 0) return undefined;
    return stringifyJson([...new Set(roles.map((role) => role.id))]);
  }

  private getSelectedRoles(interaction: ChatInputCommandInteraction, names: string[], requireFirst: boolean): Role[] {
    const roles = names
      .map((name, index) => interaction.options.getRole(name, requireFirst && index === 0))
      .filter((role): role is Role => Boolean(role));
    const invalidGuildRole = roles.find((role) => "guild" in role && role.guild?.id && role.guild.id !== interaction.guildId);
    if (invalidGuildRole) {
      throw new DomainError("このサーバーのロールだけ指定できます。", "invalid_admin_role_guild");
    }
    return roles;
  }

  private voiceRewardClearPatch(field: string): Parameters<SettingsService["updateVoiceRewardSettings"]>[1] {
    switch (field) {
      case "eligible-vcs":
        return { eligible_channel_ids_json: stringifyJson([]) };
      case "excluded-vcs":
        return { excluded_channel_ids_json: stringifyJson([]) };
      case "eligible-roles":
        return { eligible_role_ids_json: stringifyJson([]) };
      case "excluded-roles":
        return { excluded_role_ids_json: stringifyJson([]) };
      default:
        throw new DomainError("解除できるVC報酬設定ではありません。", "invalid_voice_reward_clear_field");
    }
  }

  private assertLogChannelSendable(channel: ResolvedLogChannel, interaction: ChatInputCommandInteraction): void {
    if (!("send" in channel) || typeof channel.send !== "function") {
      throw new DomainError("ログチャンネルには送信可能なテキストチャンネルを指定してください。", "invalid_log_channel");
    }
    const botId = this.client.user?.id;
    if (!botId) return;
    const permissions = channel.permissionsFor?.(botId);
    if (permissions && !permissions.has(PermissionFlagsBits.SendMessages)) {
      throw new DomainError("Botがメッセージを送信できるチャンネルを指定してください。", "log_channel_not_sendable");
    }
    if (interaction.guildId && channel.guildId && channel.guildId !== interaction.guildId) {
      throw new DomainError("このサーバーのチャンネルだけ指定できます。", "invalid_log_channel_guild");
    }
  }

  private formatDeletionError(error: unknown): string {
    return this.formatDiscordError(error, "Discordチャンネル削除に失敗しました。");
  }

  private formatDiscordError(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message) {
      return error.message.slice(0, 200);
    }
    return fallback;
  }
}
