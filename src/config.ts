import "dotenv/config";

export interface AppConfig {
  appName: string;
  botDisplayName: string;
  discordToken: string;
  clientId: string;
  guildId: string;
  databasePath: string;
  adminRoleIds: string[];
  adminAllowAll: boolean;
  logChannelId: string | null;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} が設定されていません。`);
  }
  return value;
}

function csv(value: string | undefined): string[] {
  return value
    ? value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
}

function booleanFlag(value: string | undefined): boolean {
  return value === "true" || value === "1";
}

export function loadConfig(): AppConfig {
  const adminAllowAll = resolveAdminAllowAll(process.env.ADMIN_ALLOW_ALL, process.env.NODE_ENV);
  const config = {
    appName: process.env.APP_NAME || "酒場のマスター",
    botDisplayName: process.env.BOT_DISPLAY_NAME || "酒場のマスター",
    discordToken: required("DISCORD_TOKEN"),
    clientId: required("CLIENT_ID"),
    guildId: required("GUILD_ID"),
    databasePath: required("DATABASE_PATH"),
    adminRoleIds: csv(process.env.ADMIN_ROLE_IDS),
    adminAllowAll,
    logChannelId: process.env.LOG_CHANNEL_ID || null
  };
  return config;
}

export function resolveAdminAllowAll(value: string | undefined, env = process.env.NODE_ENV): boolean {
  const enabled = booleanFlag(value);
  if (!enabled) return false;
  if (env !== "production") return true;
  warnUnsafeProductionConfig();
  return false;
}

export function warnUnsafeProductionConfig(): void {
  console.warn(
    [
      "警告: NODE_ENV=production では ADMIN_ALLOW_ALL=true を無効化します。",
      "本番の管理者経路はDiscord管理者権限、またはDBに保存した管理者ロール設定だけを使ってください。"
    ].join(" ")
  );
}
