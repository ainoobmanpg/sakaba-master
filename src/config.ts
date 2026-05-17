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
  const config = {
    appName: process.env.APP_NAME || "酒場のマスター",
    botDisplayName: process.env.BOT_DISPLAY_NAME || "酒場のマスター",
    discordToken: required("DISCORD_TOKEN"),
    clientId: required("CLIENT_ID"),
    guildId: required("GUILD_ID"),
    databasePath: required("DATABASE_PATH"),
    adminRoleIds: csv(process.env.ADMIN_ROLE_IDS),
    adminAllowAll: booleanFlag(process.env.ADMIN_ALLOW_ALL),
    logChannelId: process.env.LOG_CHANNEL_ID || null
  };
  warnUnsafeProductionConfig(config);
  return config;
}

export function warnUnsafeProductionConfig(config: Pick<AppConfig, "adminAllowAll">, env = process.env.NODE_ENV): void {
  if (env !== "production" || !config.adminAllowAll) return;
  console.warn(
    [
      "警告: NODE_ENV=production で ADMIN_ALLOW_ALL=true が有効です。",
      "一時的な初期確認または復旧時だけに限定し、実運用前に ADMIN_ROLE_IDS またはDBの管理者ロール設定へ切り替えてください。"
    ].join(" ")
  );
}
