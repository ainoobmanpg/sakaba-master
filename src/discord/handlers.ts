import type { ChatInputCommandInteraction, Client, PermissionsBitField } from "discord.js";
import { ChannelType, MessageFlags, PermissionFlagsBits } from "discord.js";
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

interface ResolvedLogChannel {
  id: string;
  guildId?: string | null;
  send?: unknown;
  permissionsFor?: (userId: string) => PermissionsBitField | { has(permission: bigint): boolean } | null;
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
  voiceRewardSessions: "VC報酬チェック対象セッション数"
};

const DISPLAY_VALUE_LABELS: Record<string, string> = {
  wallet: "財布",
  bank: "銀行",
  all: "全体",
  user_command: "ユーザーコマンド",
  admin_command: "管理者コマンド",
  discord_api_failure: "Discord連携失敗",
  rental_voice_channel: "レンタルVC",
  voice_reward_session: "VC報酬セッション"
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
    if (subcommand === "settings-show") {
      const settings = this.settings.getRentalVoiceSettings(guildId);
      await replyEphemeral(interaction, await this.formatRentalVoiceSettings(settings));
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
    if (subcommand === "settings-clear") {
      const reason = interaction.options.getString("reason", true);
      const field = interaction.options.getString("field", true);
      if (field !== "category") {
        throw new DomainError("解除できるレンタルVC設定は category だけです。", "invalid_rental_voice_clear_field");
      }
      const before = this.settings.getRentalVoiceSettings(guildId);
      this.settings.updateRentalVoiceSettings(guildId, { category_id: null });
      const after = this.settings.getRentalVoiceSettings(guildId);
      this.economy.createAdminAudit({
        guildId,
        actorUserId: interaction.user.id,
        action: "admin_vc_settings",
        reason,
        before,
        after
      });
      await replyEphemeral(interaction, "レンタルVC作成カテゴリを解除しました。");
      return;
    }
    const rentalId = interaction.options.getInteger("id", true);
    const reason = interaction.options.getString("reason", true);
    const before = this.rentals.getRentalForGuild(guildId, rentalId);
    this.rentals.markDeleted(rentalId, interaction.user.id, "admin_deleted");
    await this.tryDeleteRentalDiscordChannel(rentalId, before.channel_id, interaction.user.id);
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
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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
      const channel = interaction.options.getChannel("channel", true);
      this.assertLogChannelSendable(channel, interaction);
      this.settings.updateGuildSettings(interaction.guildId as string, {
        log_channel_id: channel.id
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

  private formatTransactions(
    rows: Array<{ id: number; type: string; amount: number; currency_name_snapshot?: string; created_at: string }>
  ): string {
    if (rows.length === 0) return "履歴はありません。";
    return this.truncateMessage(
      rows
        .map((row) => `取引番号 #${row.id}: ${this.formatTransactionType(row.type)} / 金額: ${row.amount}${row.currency_name_snapshot ?? ""} / 日時: ${row.created_at}`)
        .join("\n")
    );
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
            `詳細: ${this.compactJson(row.details_json)}`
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

  private isSnowflake(value: string): boolean {
    return /^\d{17,20}$/.test(value);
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
    if (error instanceof Error && error.message) {
      return error.message.slice(0, 200);
    }
    return "Discordチャンネル削除に失敗しました。";
  }
}
