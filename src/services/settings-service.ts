import type { SqliteDatabase } from "../db/database.js";
import type { GuildSettingsRow, RentalVoiceSettingsRow, VoiceRewardSettingsRow } from "../db/rows.js";
import { stringifyJson } from "../shared/json.js";
import { nowIso } from "../shared/time.js";

export interface BootstrapGuildInput {
  guildId: string;
  appName?: string;
  botDisplayName?: string;
  currencyName?: string;
  adminRoleIds?: string[];
  logChannelId?: string | null;
}

export class SettingsService {
  constructor(private readonly db: SqliteDatabase) {}

  bootstrapGuild(input: BootstrapGuildInput): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO guild_settings (
          guild_id, app_name, bot_display_name, currency_name, log_channel_id,
          admin_role_ids_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.guildId,
        input.appName ?? "酒場のマスター",
        input.botDisplayName ?? "酒場のマスター",
        input.currencyName ?? "ゴールド",
        input.logChannelId ?? null,
        stringifyJson(input.adminRoleIds ?? []),
        now,
        now
      );

    this.db
      .prepare(
        `INSERT OR IGNORE INTO voice_reward_settings (
          guild_id, interval_minutes, reward_amount, cap_amount, cap_window,
          eligible_channel_ids_json, excluded_channel_ids_json,
          eligible_role_ids_json, excluded_role_ids_json, updated_at
        ) VALUES (?, 30, 150, 600, 'daily', '[]', '[]', '[]', '[]', ?)`
      )
      .run(input.guildId, now);

    this.db
      .prepare(
        `INSERT OR IGNORE INTO rental_voice_settings (
          guild_id, purchase_mode, price_amount, duration_minutes,
          extension_price_amount, extension_duration_minutes, delete_when_empty_minutes,
          category_id, updated_at
        ) VALUES (?, 'create_payment', 0, 60, 0, 60, 30, NULL, ?)`
      )
      .run(input.guildId, now);
  }

  getGuildSettings(guildId: string): GuildSettingsRow {
    const row = this.db
      .prepare("SELECT * FROM guild_settings WHERE guild_id = ?")
      .get(guildId) as GuildSettingsRow | undefined;
    if (!row) {
      throw new Error(`guild_settings が見つかりません: ${guildId}`);
    }
    return row;
  }

  getCurrencyName(guildId: string): string {
    return this.getGuildSettings(guildId).currency_name;
  }

  updateGuildSettings(
    guildId: string,
    patch: Partial<Pick<GuildSettingsRow, "app_name" | "bot_display_name" | "currency_name" | "log_channel_id" | "admin_role_ids_json">>
  ): void {
    const current = this.getGuildSettings(guildId);
    this.db
      .prepare(
        `UPDATE guild_settings SET
          app_name = ?,
          bot_display_name = ?,
          currency_name = ?,
          log_channel_id = ?,
          admin_role_ids_json = ?,
          updated_at = ?
        WHERE guild_id = ?`
      )
      .run(
        patch.app_name ?? current.app_name,
        patch.bot_display_name ?? current.bot_display_name,
        patch.currency_name ?? current.currency_name,
        patch.log_channel_id ?? current.log_channel_id,
        patch.admin_role_ids_json ?? current.admin_role_ids_json,
        nowIso(),
        guildId
      );
  }

  getVoiceRewardSettings(guildId: string): VoiceRewardSettingsRow {
    const row = this.db
      .prepare("SELECT * FROM voice_reward_settings WHERE guild_id = ?")
      .get(guildId) as VoiceRewardSettingsRow | undefined;
    if (!row) {
      throw new Error(`voice_reward_settings が見つかりません: ${guildId}`);
    }
    return row;
  }

  updateVoiceRewardSettings(
    guildId: string,
    patch: Partial<
      Pick<
        VoiceRewardSettingsRow,
        | "interval_minutes"
        | "reward_amount"
        | "cap_amount"
        | "cap_window"
        | "eligible_channel_ids_json"
        | "excluded_channel_ids_json"
        | "eligible_role_ids_json"
        | "excluded_role_ids_json"
      >
    >
  ): void {
    const current = this.getVoiceRewardSettings(guildId);
    this.db
      .prepare(
        `UPDATE voice_reward_settings SET
          interval_minutes = ?,
          reward_amount = ?,
          cap_amount = ?,
          cap_window = ?,
          eligible_channel_ids_json = ?,
          excluded_channel_ids_json = ?,
          eligible_role_ids_json = ?,
          excluded_role_ids_json = ?,
          updated_at = ?
        WHERE guild_id = ?`
      )
      .run(
        patch.interval_minutes ?? current.interval_minutes,
        patch.reward_amount ?? current.reward_amount,
        patch.cap_amount ?? current.cap_amount,
        patch.cap_window ?? current.cap_window,
        patch.eligible_channel_ids_json ?? current.eligible_channel_ids_json,
        patch.excluded_channel_ids_json ?? current.excluded_channel_ids_json,
        patch.eligible_role_ids_json ?? current.eligible_role_ids_json,
        patch.excluded_role_ids_json ?? current.excluded_role_ids_json,
        nowIso(),
        guildId
      );
  }

  getRentalVoiceSettings(guildId: string): RentalVoiceSettingsRow {
    const row = this.db
      .prepare("SELECT * FROM rental_voice_settings WHERE guild_id = ?")
      .get(guildId) as RentalVoiceSettingsRow | undefined;
    if (!row) {
      throw new Error(`rental_voice_settings が見つかりません: ${guildId}`);
    }
    return row;
  }

  updateRentalVoiceSettings(
    guildId: string,
    patch: Partial<
      Pick<
        RentalVoiceSettingsRow,
        | "purchase_mode"
        | "price_amount"
        | "duration_minutes"
        | "extension_price_amount"
        | "extension_duration_minutes"
        | "delete_when_empty_minutes"
        | "category_id"
      >
    >
  ): void {
    const current = this.getRentalVoiceSettings(guildId);
    this.db
      .prepare(
        `UPDATE rental_voice_settings SET
          purchase_mode = ?,
          price_amount = ?,
          duration_minutes = ?,
          extension_price_amount = ?,
          extension_duration_minutes = ?,
          delete_when_empty_minutes = ?,
          category_id = ?,
          updated_at = ?
        WHERE guild_id = ?`
      )
      .run(
        patch.purchase_mode ?? current.purchase_mode,
        patch.price_amount ?? current.price_amount,
        patch.duration_minutes ?? current.duration_minutes,
        patch.extension_price_amount ?? current.extension_price_amount,
        patch.extension_duration_minutes ?? current.extension_duration_minutes,
        patch.delete_when_empty_minutes ?? current.delete_when_empty_minutes,
        patch.category_id !== undefined ? patch.category_id : current.category_id,
        nowIso(),
        guildId
      );
  }
}
