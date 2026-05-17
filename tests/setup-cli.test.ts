import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const tempDirectories: string[] = [];
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const setupScript = path.join(repoRoot, "scripts", "setup.mjs");
const setupShellScript = path.join(repoRoot, "scripts", "setup.sh");
const setupPowerShellScript = path.join(repoRoot, "scripts", "setup.ps1");

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("setup CLI", () => {
  it("reports missing .env in check-only mode without writing files", async () => {
    const directory = await createTempProject();

    const result = await runSetup(directory, ["--check-only", "--no-input"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("DISCORD_TOKEN");
    await expect(stat(path.join(directory, ".env"))).rejects.toThrow();
  });

  it("does not update an existing .env in check-only mode", async () => {
    const directory = await createTempProject();
    await writeFile(
      path.join(directory, ".env"),
      [
        "DISCORD_TOKEN=super-secret-token",
        "CLIENT_ID=123456789012345678",
        "GUILD_ID=123456789012345679",
        ""
      ].join("\n"),
      "utf8"
    );
    const before = await readFile(path.join(directory, ".env"), "utf8");

    const result = await runSetup(directory, ["--check-only", "--no-input"]);

    expect(result.code).toBe(1);
    expect(await readFile(path.join(directory, ".env"), "utf8")).toBe(before);
    expect(result.stderr).toContain("DATABASE_PATH");
  });

  it("creates .env from .env.example in no-input mode and fails on missing required values", async () => {
    const directory = await createTempProject();

    const result = await runSetup(directory, ["--no-input"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("DISCORD_TOKEN");
    const env = await readFile(path.join(directory, ".env"), "utf8");
    expect(env).toContain("DATABASE_PATH=./sakaba.sqlite");
  });

  it("adds the default DATABASE_PATH to an existing .env when other required values are present", async () => {
    const directory = await createTempProject();
    await writeFile(
      path.join(directory, ".env"),
      [
        "DISCORD_TOKEN=super-secret-token",
        "CLIENT_ID=123456789012345678",
        "GUILD_ID=123456789012345679",
        "ADMIN_ROLE_IDS=123456789012345680",
        "ADMIN_ALLOW_ALL=false",
        "LOG_CHANNEL_ID=123456789012345681",
        ""
      ].join("\n"),
      "utf8"
    );
    const { directory: stubDirectory, logPath } = await createPnpmStub();

    const result = await runSetup(directory, ["--no-input"], { pathPrefix: stubDirectory });

    expect(result.code).toBe(0);
    const env = await readFile(path.join(directory, ".env"), "utf8");
    expect(env).toContain("DATABASE_PATH=./sakaba.sqlite");
    expect(await readFile(logPath, "utf8")).toContain("smoke-test");
  });

  it("does not overwrite an existing .env and does not print DISCORD_TOKEN", async () => {
    const directory = await createTempProject();
    await writeFile(
      path.join(directory, ".env"),
      [
        "DISCORD_TOKEN=super-secret-token",
        "CLIENT_ID=123456789012345678",
        "GUILD_ID=123456789012345679",
        "DATABASE_PATH=./custom.sqlite",
        "ADMIN_ROLE_IDS=123456789012345680",
        "ADMIN_ALLOW_ALL=false",
        "LOG_CHANNEL_ID=123456789012345681",
        ""
      ].join("\n"),
      "utf8"
    );

    const before = await readFile(path.join(directory, ".env"), "utf8");
    const result = await runSetup(directory, ["--check-only", "--no-input"]);
    const after = await readFile(path.join(directory, ".env"), "utf8");

    expect(result.code).toBe(0);
    expect(after).toBe(before);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain("super-secret-token");
  });

  it("rejects invalid Discord Snowflake values", async () => {
    const directory = await createTempProject();
    await writeFile(
      path.join(directory, ".env"),
      [
        "DISCORD_TOKEN=super-secret-token",
        "CLIENT_ID=client",
        "GUILD_ID=123456789012345679",
        "DATABASE_PATH=./custom.sqlite",
        "ADMIN_ROLE_IDS=123456789012345680,role",
        "LOG_CHANNEL_ID=channel",
        ""
      ].join("\n"),
      "utf8"
    );

    const result = await runSetup(directory, ["--check-only", "--no-input"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("CLIENT_ID");
    expect(result.stderr).toContain("LOG_CHANNEL_ID");
    expect(result.stderr).toContain("ADMIN_ROLE_IDS");
  });

  it("provides Linux/macOS and PowerShell wrapper entrypoints", async () => {
    const shellScript = await readFile(setupShellScript, "utf8");
    const powerShellScript = await readFile(setupPowerShellScript, "utf8");

    expect(shellScript).toContain("node scripts/setup.mjs");
    expect(powerShellScript).toContain("node scripts/setup.mjs");
  });

  it("accepts the argument separator passed by pnpm run", async () => {
    const directory = await createTempProject();

    const result = await runSetup(directory, ["--", "--help"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("pnpm run setup");
  });

  it("prioritizes help over unknown options", async () => {
    const directory = await createTempProject();

    const result = await runSetup(directory, ["--bad-option", "--help"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("--mode production-check");
    expect(result.stderr).toBe("");
  });

  it("rejects unknown options with a Japanese error", async () => {
    const directory = await createTempProject();

    const result = await runSetup(directory, ["--unknown"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("未知のオプションです");
  });

  it("fails in no-input mode when required values are missing", async () => {
    const directory = await createTempProject();

    const result = await runSetup(directory, ["--no-input"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("不足している必須項目");
    expect(result.stderr).toContain("DISCORD_TOKEN");
  });

  it("fails without prompting when stdin is not a TTY", async () => {
    const directory = await createTempProject();

    const result = await runSetup(directory, []);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("対話入力できないため");
    expect(result.stderr).toContain("DISCORD_TOKEN");
  });

  it("fails with guidance when pnpm is unavailable", async () => {
    const directory = await createTempProjectWithCompleteEnv();
    const emptyPathDirectory = await mkdtemp(path.join(os.tmpdir(), "sakaba-empty-path-"));
    tempDirectories.push(emptyPathDirectory);

    const result = await runSetup(directory, ["--check-only", "--no-input"], {
      pathOverride: emptyPathDirectory
    });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("pnpm が見つかりません");
    expect(result.stderr).toContain("corepack enable");
  });

  it("runs only the safe local command sequence in local mode", async () => {
    const directory = await createTempProjectWithCompleteEnv();
    const { directory: stubDirectory, logPath } = await createPnpmStub();

    const result = await runSetup(directory, ["--mode", "local", "--no-input"], { pathPrefix: stubDirectory });

    expect(result.code).toBe(0);
    expect((await readFile(logPath, "utf8")).trim().split("\n")).toEqual([
      "--version",
      "install --frozen-lockfile",
      "typecheck",
      "build",
      "smoke-test"
    ]);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain("deploy-commands");
    expect(`${result.stdout}\n${result.stderr}`).not.toContain("smoke-test:live");
  });

  it("does not write .env or run local checks in production-check mode", async () => {
    const directory = await createTempProject();
    await writeFile(
      path.join(directory, ".env"),
      [
        "DISCORD_TOKEN=super-secret-token",
        "CLIENT_ID=123456789012345678",
        "GUILD_ID=123456789012345679",
        "DATABASE_PATH=./sakaba.sqlite",
        "ADMIN_ALLOW_ALL=true",
        ""
      ].join("\n"),
      "utf8"
    );
    const before = await readFile(path.join(directory, ".env"), "utf8");
    const { directory: stubDirectory, logPath } = await createPnpmStub();

    const result = await runSetup(directory, ["--mode", "production-check"], { pathPrefix: stubDirectory });

    expect(result.code).toBe(0);
    expect(await readFile(path.join(directory, ".env"), "utf8")).toBe(before);
    expect((await readFile(logPath, "utf8")).trim()).toBe("--version");
    expect(result.stdout).toContain("ADMIN_ALLOW_ALL=true");
    expect(result.stdout).toContain("ADMIN_ROLE_IDS が未設定");
    expect(result.stdout).toContain("LOG_CHANNEL_ID が未設定");
    expect(result.stdout).toContain("ローカルDB");
    expect(result.stdout).toContain("pnpm smoke-test:live");
    expect(result.stdout).toContain("自動実行しません");
  });
});

async function createTempProject(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sakaba-setup-cli-"));
  tempDirectories.push(directory);
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ packageManager: "pnpm@9.15.0" }, null, 2),
    "utf8"
  );
  await writeFile(
    path.join(directory, ".env.example"),
    [
      "DISCORD_TOKEN=",
      "CLIENT_ID=",
      "GUILD_ID=",
      "DATABASE_PATH=./sakaba.sqlite",
      "ADMIN_ROLE_IDS=",
      "ADMIN_ALLOW_ALL=false",
      "LOG_CHANNEL_ID=",
      ""
    ].join("\n"),
    "utf8"
  );
  return directory;
}

async function createTempProjectWithCompleteEnv(): Promise<string> {
  const directory = await createTempProject();
  await writeFile(
    path.join(directory, ".env"),
    [
      "DISCORD_TOKEN=super-secret-token",
      "CLIENT_ID=123456789012345678",
      "GUILD_ID=123456789012345679",
      "DATABASE_PATH=/var/lib/sakaba-master/sakaba-master.sqlite",
      "ADMIN_ROLE_IDS=123456789012345680",
      "ADMIN_ALLOW_ALL=false",
      "LOG_CHANNEL_ID=123456789012345681",
      ""
    ].join("\n"),
    "utf8"
  );
  return directory;
}

async function createPnpmStub(): Promise<{ directory: string; logPath: string }> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sakaba-pnpm-stub-"));
  tempDirectories.push(directory);
  const logPath = path.join(directory, "pnpm.log");
  const stubPath = path.join(directory, "pnpm");
  await writeFile(
    stubPath,
    [
      "#!/usr/bin/env sh",
      `printf '%s\\n' "$*" >> ${JSON.stringify(logPath)}`,
      "if [ \"$1\" = \"--version\" ]; then",
      "  printf '9.15.0\\n'",
      "fi",
      "exit 0",
      ""
    ].join("\n"),
    "utf8"
  );
  await chmod(stubPath, 0o755);
  return { directory, logPath };
}

async function runSetup(
  cwd: string,
  args: string[],
  options: { pathPrefix?: string; pathOverride?: string } = {}
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [setupScript, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: options.pathOverride ?? (options.pathPrefix ? `${options.pathPrefix}${path.delimiter}${process.env.PATH ?? ""}` : process.env.PATH)
      }
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data.toString("utf8");
    });
    child.stderr.on("data", (data) => {
      stderr += data.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
