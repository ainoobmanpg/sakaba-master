#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output, stderr } from "node:process";
import { constants } from "node:fs";
import { access, copyFile, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";

const ENV_FILE = ".env";
const ENV_EXAMPLE_FILE = ".env.example";
const DEFAULT_DATABASE_PATH = "./sakaba.sqlite";
const REQUIRED_KEYS = ["DISCORD_TOKEN", "CLIENT_ID", "GUILD_ID", "DATABASE_PATH"];
const OPTIONAL_PROMPT_KEYS = ["ADMIN_ROLE_IDS", "LOG_CHANNEL_ID"];
const SNOWFLAKE_KEYS = ["CLIENT_ID", "GUILD_ID", "LOG_CHANNEL_ID"];
const CSV_SNOWFLAKE_KEYS = ["ADMIN_ROLE_IDS"];
const MODES = ["local", "production-check"];

const HELP = `酒場のマスター セットアップCLI

使い方:
  pnpm run setup
  pnpm run setup -- --check-only
  pnpm run setup -- --no-input
  pnpm run setup -- --mode production-check
  node scripts/setup.mjs [options]

オプション:
  -h, --help                 このヘルプを表示します。他のオプションより優先します。
  --mode local               ローカルセットアップを実行します。既定値です。
  --mode production-check    本番前の読み取り専用チェックを実行します。
  --check-only               ファイル更新やインストールをせず、環境と .env の不足だけ確認します。
  --no-input                 対話入力なしで実行します。不足があれば終了コード1で失敗します。

このCLIが自動実行する確認:
  pnpm install --frozen-lockfile
  pnpm typecheck
  pnpm build
  pnpm smoke-test

このCLIが自動実行しない操作:
  pnpm deploy-commands / pnpm start / pnpm smoke-test:live / systemd操作 / 本番DB操作 / db-migrate --apply`;

class SetupError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  installInterruptHandler();

  if (options.mode === "production-check") {
    console.log("酒場のマスターの本番前チェックを読み取り専用で実行します。");
  } else {
    console.log("酒場のマスターのローカルセットアップを確認します。");
  }
  if (options.checkOnly) {
    console.log("check-only: ファイル更新とコマンド実行は行いません。");
  }
  printSafetyReminder();

  await checkNodeVersion();
  await checkPnpmAvailable();

  const envState = await loadEnvState(options);
  const envResult = await prepareEnv(envState, options);
  reportEnvResult(envResult, options);

  if (options.mode === "production-check") {
    reportProductionCheck(envResult.finalValues);
    printProductionManualSteps();
    return;
  }

  if (options.checkOnly) {
    printNextSteps();
    return;
  }

  await runChecks();
  printNextSteps();
}

function parseArgs(args) {
  if (args[0] === "--") {
    args = args.slice(1);
  }
  if (args.includes("-h") || args.includes("--help")) {
    return {
      help: true,
      checkOnly: false,
      noInput: false,
      mode: "local"
    };
  }

  const options = {
    help: false,
    checkOnly: false,
    noInput: false,
    mode: "local"
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--check-only") {
      options.checkOnly = true;
    } else if (arg === "--no-input") {
      options.noInput = true;
    } else if (arg === "--mode") {
      const mode = args[index + 1];
      if (!mode || mode.startsWith("-")) {
        throw new SetupError(`--mode には ${MODES.join(" または ")} を指定してください。\n\n${HELP}`);
      }
      if (!MODES.includes(mode)) {
        throw new SetupError(`未対応の mode です: ${mode}\n指定できる値: ${MODES.join(", ")}`);
      }
      options.mode = mode;
      index += 1;
    } else if (arg.startsWith("--mode=")) {
      const mode = arg.slice("--mode=".length);
      if (!MODES.includes(mode)) {
        throw new SetupError(`未対応の mode です: ${mode}\n指定できる値: ${MODES.join(", ")}`);
      }
      options.mode = mode;
    } else {
      throw new SetupError(`未知のオプションです: ${arg}\n\n${HELP}`);
    }
  }

  if (options.mode === "production-check") {
    options.checkOnly = true;
    options.noInput = true;
  }

  return options;
}

function installInterruptHandler() {
  process.once("SIGINT", () => {
    stderr.write("\nエラー: セットアップを中断しました。\n");
    process.exit(130);
  });
}

async function checkNodeVersion() {
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  if (!Number.isFinite(major) || major < 20) {
    throw new SetupError(`Node.js 20以上が必要です。現在のバージョン: ${process.version}`);
  }
  console.log(`OK: Node.js ${process.version}`);
}

async function checkPnpmAvailable() {
  try {
    await runCommand("pnpm", ["--version"], { capture: true });
    console.log("OK: pnpm が使えます。");
  } catch {
    throw new SetupError("pnpm が見つかりません。Node.js 20以上を入れた後、corepack enable などで pnpm を有効化してください。");
  }
}

async function loadEnvState(options) {
  const envExists = await exists(ENV_FILE);
  const exampleExists = await exists(ENV_EXAMPLE_FILE);

  if (!envExists && !exampleExists) {
    throw new SetupError(`${ENV_FILE} がなく、${ENV_EXAMPLE_FILE} も見つかりません。リポジトリ直下で実行してください。`);
  }

  if (!envExists && options.checkOnly) {
    const exampleContent = await readFile(ENV_EXAMPLE_FILE, "utf8");
    return {
      exists: false,
      created: false,
      content: exampleContent,
      source: ENV_EXAMPLE_FILE
    };
  }

  if (!envExists) {
    await copyFile(ENV_EXAMPLE_FILE, ENV_FILE, constants.COPYFILE_EXCL);
    console.log(`OK: ${ENV_EXAMPLE_FILE} から ${ENV_FILE} を作成しました。`);
    return {
      exists: true,
      created: true,
      content: await readFile(ENV_FILE, "utf8"),
      source: ENV_FILE
    };
  }

  return {
    exists: true,
    created: false,
    content: await readFile(ENV_FILE, "utf8"),
    source: ENV_FILE
  };
}

async function prepareEnv(envState, options) {
  const parsed = parseEnv(envState.content);
  const values = new Map(parsed.values);
  const proposed = new Map();
  const warnings = [];

  if (!values.get("DATABASE_PATH") && !options.checkOnly && options.mode !== "production-check") {
    proposed.set("DATABASE_PATH", DEFAULT_DATABASE_PATH);
  } else if (!values.get("DATABASE_PATH") && options.checkOnly && options.mode !== "production-check") {
    warnings.push(`DATABASE_PATH が空です。通常実行では ${DEFAULT_DATABASE_PATH} を提案します。`);
  }

  const promptKeys = [...REQUIRED_KEYS, ...OPTIONAL_PROMPT_KEYS, "ADMIN_ALLOW_ALL"];
  const needsPrompt = promptKeys.filter((key) => !valueOrProposed(values, proposed, key));

  if (needsPrompt.length > 0 && options.noInput) {
    const missingRequired = REQUIRED_KEYS.filter((key) => !valueOrProposed(values, proposed, key));
    if (missingRequired.length > 0) {
      throw new SetupError(`不足している必須項目があります: ${missingRequired.join(", ")}`);
    }
  } else if (needsPrompt.length > 0 && !options.checkOnly) {
    await promptForValues(values, proposed, needsPrompt);
  }

  const finalValues = new Map(values);
  for (const [key, value] of proposed) finalValues.set(key, value);

  const validation = validateEnv(finalValues);
  warnings.push(...validation.warnings);
  if (validation.errors.length > 0) {
    throw new SetupError(validation.errors.join("\n"));
  }

  if (isAdminAllowAllTrue(finalValues.get("ADMIN_ALLOW_ALL"))) {
    warnings.push("ADMIN_ALLOW_ALL=true は開発確認や一時復旧用です。通常運用では管理者ロールを設定し、falseへ戻してください。");
  }

  const changes = collectChanges(values, proposed);
  if (!options.checkOnly && changes.length > 0) {
    printEnvChangeSummary(changes);
    const nextContent = updateEnvContent(parsed, proposed);
    await writeFile(ENV_FILE, nextContent, "utf8");
    console.log(`OK: ${ENV_FILE} を更新しました。`);
  }

  return {
    envState,
    finalValues,
    missingRequired: REQUIRED_KEYS.filter((key) => !valueOrProposed(values, proposed, key)),
    changes,
    warnings
  };
}

async function promptForValues(values, proposed, keys) {
  if (!input.isTTY || !output.isTTY) {
    const missingRequired = REQUIRED_KEYS.filter((key) => !valueOrProposed(values, proposed, key));
    if (missingRequired.length > 0) {
      throw new SetupError(`対話入力できないため、不足している必須項目を入力できません: ${missingRequired.join(", ")}`);
    }
    return;
  }

  for (const key of keys) {
    if (valueOrProposed(values, proposed, key)) continue;
    if (key === "DISCORD_TOKEN") {
      const token = await questionHidden("DISCORD_TOKEN を入力してください（表示しません）: ");
      if (token) proposed.set(key, token);
    } else if (key === "ADMIN_ALLOW_ALL") {
      const answer = await questionVisible("ADMIN_ALLOW_ALL を true にしますか？通常運用では false です [false]: ");
      proposed.set(key, normalizeBooleanAnswer(answer, "false"));
    } else if (key === "ADMIN_ROLE_IDS") {
      const answer = await questionVisible("ADMIN_ROLE_IDS を入力してください（カンマ区切り、後で設定するなら空欄）: ");
      if (answer.trim()) proposed.set(key, answer.trim());
    } else if (key === "LOG_CHANNEL_ID") {
      const answer = await questionVisible("LOG_CHANNEL_ID を入力してください（後で設定するなら空欄）: ");
      if (answer.trim()) proposed.set(key, answer.trim());
    } else {
      const answer = await questionVisible(`${key} を入力してください: `);
      if (answer.trim()) proposed.set(key, answer.trim());
    }
  }
}

async function questionVisible(prompt) {
  const rl = createInterface({ input, output });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}

async function questionHidden(prompt) {
  output.write(prompt);
  const wasRaw = input.isRaw;
  input.setRawMode(true);
  input.resume();

  return await new Promise((resolve, reject) => {
    let value = "";
    const onData = (buffer) => {
      const chunk = buffer.toString("utf8");
      for (const char of chunk) {
        if (char === "\u0003") {
          cleanup();
          reject(new SetupError("セットアップを中断しました。", 130));
          return;
        }
        if (char === "\r" || char === "\n") {
          output.write("\n");
          cleanup();
          resolve(value.trim());
          return;
        }
        if (char === "\b" || char === "\u007f") {
          value = value.slice(0, -1);
          continue;
        }
        value += char;
      }
    };
    const cleanup = () => {
      input.off("data", onData);
      input.setRawMode(wasRaw);
    };
    input.on("data", onData);
  });
}

function normalizeBooleanAnswer(answer, defaultValue) {
  const normalized = answer.trim().toLowerCase();
  if (!normalized) return defaultValue;
  if (["y", "yes", "true", "1"].includes(normalized)) return "true";
  if (["n", "no", "false", "0"].includes(normalized)) return "false";
  return normalized;
}

function parseEnv(content) {
  const lines = content.split(/\r?\n/);
  const values = new Map();
  const keyLineIndexes = new Map();

  lines.forEach((line, index) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) return;
    const key = match[1];
    values.set(key, unquoteEnvValue(match[2].trim()));
    keyLineIndexes.set(key, index);
  });

  return { lines, values, keyLineIndexes, hasFinalNewline: content.endsWith("\n") };
}

function unquoteEnvValue(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function updateEnvContent(parsed, proposed) {
  const lines = [...parsed.lines];
  for (const [key, value] of proposed) {
    const serialized = `${key}=${serializeEnvValue(value)}`;
    const index = parsed.keyLineIndexes.get(key);
    if (index === undefined) {
      if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
      lines.push(serialized);
    } else {
      lines[index] = serialized;
    }
  }
  let content = lines.join("\n");
  if (parsed.hasFinalNewline && !content.endsWith("\n")) content += "\n";
  return content;
}

function serializeEnvValue(value) {
  if (/[\s#"'\\]/.test(value)) {
    return JSON.stringify(value);
  }
  return value;
}

function valueOrProposed(values, proposed, key) {
  return proposed.get(key) ?? values.get(key) ?? "";
}

function validateEnv(values) {
  const errors = [];
  const warnings = [];

  for (const key of REQUIRED_KEYS) {
    if (!values.get(key)) errors.push(`${key} が設定されていません。`);
  }

  for (const key of SNOWFLAKE_KEYS) {
    const value = values.get(key);
    if (value && !isSnowflake(value)) {
      errors.push(`${key} はDiscord Snowflake形式（17〜20桁の数字）に見えません。`);
    }
  }

  for (const key of CSV_SNOWFLAKE_KEYS) {
    const value = values.get(key);
    if (!value) continue;
    const invalid = value.split(",").map((item) => item.trim()).filter((item) => item && !isSnowflake(item));
    if (invalid.length > 0) {
      errors.push(`${key} にDiscord Snowflake形式ではない値があります。`);
    }
  }

  if (!values.get("ADMIN_ROLE_IDS") && !isAdminAllowAllTrue(values.get("ADMIN_ALLOW_ALL"))) {
    warnings.push("ADMIN_ROLE_IDS が空です。初期確認後はDiscord上で管理者ロールを設定してください。");
  }

  if (!values.get("LOG_CHANNEL_ID")) {
    warnings.push("LOG_CHANNEL_ID が空です。Discord上でログチャンネルを設定してください。");
  }

  return { errors, warnings };
}

function isSnowflake(value) {
  return /^[0-9]{17,20}$/.test(value);
}

function isAdminAllowAllTrue(value) {
  return value === "true" || value === "1";
}

function collectChanges(values, proposed) {
  return [...proposed.entries()].filter(([key, value]) => values.get(key) !== value);
}

function printEnvChangeSummary(changes) {
  console.log(`${ENV_FILE} の更新予定:`);
  for (const [key, value] of changes) {
    if (key === "DISCORD_TOKEN") {
      console.log(`- ${key}: 入力済み（値は表示しません）`);
    } else {
      console.log(`- ${key}: ${value || "空欄"}`);
    }
  }
}

function reportEnvResult(result, options) {
  if (!result.envState.exists && options.checkOnly) {
    console.log(`注意: ${ENV_FILE} がありません。通常実行では ${ENV_EXAMPLE_FILE} から作成します。`);
  } else if (result.changes.length === 0) {
    console.log(`OK: ${ENV_FILE} の必須項目を確認しました。`);
  }

  for (const warning of result.warnings) {
    console.log(`注意: ${warning}`);
  }
}

function reportProductionCheck(values) {
  console.log("\n本番前チェック:");

  if (isAdminAllowAllTrue(values.get("ADMIN_ALLOW_ALL"))) {
    console.log("- 注意: ADMIN_ALLOW_ALL=true です。本番の通常運用前に false へ戻してください。");
  } else {
    console.log("- OK: ADMIN_ALLOW_ALL は true ではありません。");
  }

  if (!values.get("ADMIN_ROLE_IDS")) {
    console.log("- 注意: ADMIN_ROLE_IDS が未設定です。Discord上で実管理者ロールを設定してください。");
  } else {
    console.log("- OK: ADMIN_ROLE_IDS が設定されています。");
  }

  if (!values.get("LOG_CHANNEL_ID")) {
    console.log("- 注意: LOG_CHANNEL_ID が未設定です。ログチャンネルの公開範囲と送信権限を確認してください。");
  } else {
    console.log("- OK: LOG_CHANNEL_ID が設定されています。");
  }

  const databasePath = values.get("DATABASE_PATH") ?? "";
  if (looksLikeLocalDatabasePath(databasePath)) {
    console.log(`- 注意: DATABASE_PATH がローカルDB向けに見えます。本番では /var/lib/sakaba-master 配下などの固定パスを確認してください。`);
  } else if (databasePath) {
    console.log("- OK: DATABASE_PATH はローカル既定値ではありません。");
  }
}

function looksLikeLocalDatabasePath(databasePath) {
  if (!databasePath) return false;
  const normalized = databasePath.replaceAll("\\", "/");
  return (
    normalized === DEFAULT_DATABASE_PATH ||
    normalized === "sakaba.sqlite" ||
    normalized.startsWith("./") ||
    normalized.startsWith("../") ||
    normalized.startsWith("/tmp/") ||
    normalized.includes("/node_modules/") ||
    normalized.includes("/sakaba-master/sakaba.sqlite")
  );
}

async function runChecks() {
  try {
    await runStep("依存関係を確認します", "pnpm", ["install", "--frozen-lockfile"]);
    await runStep("TypeScriptを確認します", "pnpm", ["typecheck"]);
    await runStep("ビルドを確認します", "pnpm", ["build"]);
    await runStep("smoke-testを実行します", "pnpm", ["smoke-test"]);
  } catch (error) {
    if (error instanceof SetupError) {
      throw new SetupError(`${error.message}\n確認先: docs/AUTOMATED_TESTING.md と docs/OPERATIONS.md`, error.code);
    }
    throw error;
  }
}

async function runStep(label, command, args) {
  console.log(`\n== ${label}: ${command} ${args.join(" ")}`);
  await runCommand(command, args, { capture: false });
}

async function runCommand(command, args, { capture }) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
      shell: process.platform === "win32"
    });

    let stderrOutput = "";
    if (capture && child.stderr) {
      child.stderr.on("data", (data) => {
        stderrOutput += data.toString("utf8");
      });
    }

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new SetupError(`${command} ${args.join(" ")} が失敗しました。${stderrOutput.trim()}`.trim(), code ?? 1));
      }
    });
  });
}

function printNextSteps() {
  console.log("\nセットアップ確認が終わったら、Discord上で次を確認してください。");
  console.log("- /admin-config show");
  console.log("- /admin-reward show");
  console.log("- /admin-vc list");
  console.log("\nここから先のコマンド登録、Bot起動、systemd、本番DB操作は自動実行しません。");
  console.log("意味が分かる人が docs/OPERATOR_GUIDE.md と docs/OPERATIONS.md を見て進めてください。");
}

function printSafetyReminder() {
  console.log("注意: Botトークン、.env全文、SQLite DB、個人残高や履歴、Discord ID一覧を公開場所へ貼らないでください。");
}

function printProductionManualSteps() {
  console.log("\n本番前に手動で確認すること:");
  console.log("- Discord Developer Portal の Bot Token、Gateway Intent、OAuth2 scope");
  console.log("- Bot招待、ロール順、レンタルVCカテゴリとチャンネル権限");
  console.log("- ログチャンネルの公開範囲とBotの送信権限");
  console.log("- 本番SQLite DBのバックアップ、db-migrate dry-run、復旧手順");
  console.log("- 必要な場合だけ pnpm smoke-test:live を読み取り確認として実行");
  console.log("\nこのCLIは本番env編集、Bot起動、deploy-commands、db-migrate --apply、systemd操作、Discord権限変更を自動実行しません。");
}

async function exists(filePath) {
  try {
    await access(path.resolve(filePath), constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof SetupError) {
    stderr.write(`エラー: ${error.message}\n`);
    process.exitCode = error.code;
  } else {
    stderr.write(`エラー: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
