export interface WalletRow {
  guild_id: string;
  user_id: string;
  balance: number;
  is_frozen: 0 | 1;
  freeze_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface BankAccountRow extends WalletRow {}

export interface GuildSettingsRow {
  guild_id: string;
  app_name: string;
  bot_display_name: string;
  currency_name: string;
  log_channel_id: string | null;
  admin_role_ids_json: string;
  created_at: string;
  updated_at: string;
}

export interface TransactionRow {
  id: number;
  guild_id: string;
  type: string;
  from_user_id: string | null;
  to_user_id: string | null;
  wallet_delta: number;
  bank_delta: number;
  amount: number;
  currency_name_snapshot: string;
  reason: string | null;
  actor_user_id: string;
  source: string;
  related_entity_type: string | null;
  related_entity_id: string | null;
  created_at: string;
}

export interface AdminAuditLogRow {
  id: number;
  guild_id: string;
  actor_user_id: string;
  action: string;
  target_user_id: string | null;
  reason: string;
  before_json: string;
  after_json: string;
  details_json: string;
  discord_channel_id: string | null;
  discord_message_id: string | null;
  created_at: string;
}

export interface VoiceRewardSettingsRow {
  guild_id: string;
  interval_minutes: number;
  reward_amount: number;
  cap_amount: number;
  cap_window: string;
  eligible_channel_ids_json: string;
  excluded_channel_ids_json: string;
  eligible_role_ids_json: string;
  excluded_role_ids_json: string;
  updated_at: string;
}

export interface RentalVoiceSettingsRow {
  guild_id: string;
  purchase_mode: string;
  price_amount: number;
  duration_minutes: number;
  extension_price_amount: number;
  extension_duration_minutes: number;
  delete_when_empty_minutes: number;
  category_id: string | null;
  updated_at: string;
}

export interface RentalVoiceChannelRow {
  id: number;
  guild_id: string;
  owner_user_id: string;
  channel_id: string | null;
  name: string;
  purchase_mode: string;
  started_at: string | null;
  expires_at: string | null;
  last_empty_at: string | null;
  status: string;
  created_transaction_id: number | null;
  created_at: string;
  updated_at: string;
}
