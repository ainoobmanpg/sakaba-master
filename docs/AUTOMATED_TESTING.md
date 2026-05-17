# 自動テストと自動確認

この文書は、Discord上の手動確認をできるだけ機械へ寄せるための手順です。仕様判断の正本は [DESIGN.md](DESIGN.md) です。

## 方針

通常ユーザーアカウントを自動操作する self-bot やブラウザ自動操作は使いません。ローカルのモックInteractionと、必要な場合だけ実Discordの読み取り確認（Discord REST API）で確認します。

自動化の範囲:

- コマンド定義の数、名前、必須項目の順序
- ローカルDB上でのスラッシュコマンドの流れ
- 残高、銀行、送金、凍結、履歴、監査ログ
- レンタルVC作成、延長、削除の内部処理
- 実Discordサーバー上のBot参加、登録済みスラッシュコマンド、ログチャンネル取得

手動確認が残る範囲:

- Discordクライアント上でコマンド候補が人間にどう見えるか
- 実ユーザーのVC入退室によるGatewayイベント
- 本人だけに見える返信（ephemeral）のDiscordクライアント表示そのもの

## ローカル自動確認

Discordへ接続せず、インメモリSQLiteとモックInteractionで主要フローを実行します。結果は「成功/失敗/注意/未実施」で表示します。

```bash
pnpm smoke-test
```

このコマンドは内部で `pnpm build` を実行してから `dist/smoke-test.js` を起動します。失敗がある場合は終了コード1になります。

HTMLまたはJSONのレポートを残す場合:

```bash
pnpm smoke-test -- --json reports/smoke-test.json --html reports/smoke-test.html
```

セットアップCLI自体の回帰確認は `tests/setup-cli.test.ts` で行います。`.env` の作成・非上書き、`--check-only` の非更新、`--no-input` と非TTYでの失敗、Snowflake形式の簡易検証、`DISCORD_TOKEN` 非表示、`--mode local` の安全なコマンド列、`--mode production-check` の読み取り専用注意表示、Linux/macOSとPowerShellのラッパー入口を検証します。

セットアップCLIを変更した場合は、少なくとも次を実行します。

```bash
pnpm test -- tests/setup-cli.test.ts
```

## 実Discord読み取り確認

実Discordの読み取り確認（Discord REST API）を行い、対象サーバーでBotとスラッシュコマンドが見えるかを確認します。状態変更は行いません。

```bash
set -a
. /etc/sakaba-master/sakaba-master.env
set +a
pnpm smoke-test:live -- --html reports/smoke-test-live.html
```

確認する内容:

- BotトークンでBotユーザーを取得できる
- `GUILD_ID` のギルドを取得できる
- Botがそのサーバーに参加している
- `CLIENT_ID` と `GUILD_ID` に登録されたスラッシュコマンドが想定14件と一致する
- `DATABASE_PATH` のSQLite DBを読み取り専用で開き、対象サーバー設定を取得できる
- DB設定のログチャンネルを取得できる（未設定の場合だけ `LOG_CHANNEL_ID` を確認します）

`smoke-test:live` はトークン値を表示しません。envファイル全文も表示しないでください。

## DB移行前後の読み取り確認

稼働譲渡やDB復元の前後では、Discord APIではなくSQLiteの状態を読み取り専用で確認します。

```bash
pnpm handoff-check -- --database /var/lib/sakaba-master/sakaba-master.sqlite --json reports/handoff-before.json
pnpm handoff-check -- --database /var/lib/sakaba-master/sakaba-master.sqlite --json reports/handoff-after.json
```

`handoff-check` はDBを書き換えず、`schema_migrations`、`guild_settings`、財布/銀行の件数と合計、取引件数、監査ログ件数、レンタルVC状態件数、VC報酬activeセッション数を出力します。移行手順全体は [HANDOFF.md](HANDOFF.md) を参照してください。

スキーマ更新を伴うDB移行CLIは、dry-runで書き込みなしの事前確認ができます。

```bash
pnpm db-migrate -- --database /var/lib/sakaba-master/sakaba-master.sqlite --dry-run
```

一時DBやバックアップDBで自動確認する場合は、明示フラグを指定して適用します。バックアップ、before/after/comparison JSONが作成され、残高や監査件数などの危険差分があれば終了コード1になります。

```bash
pnpm db-migrate -- --database /tmp/sakaba-master.sqlite --apply --i-understand-this-writes-db
```

CLI自体の回帰確認は `tests/db-migrate.test.ts` で行います。dry-runがDBを書き換えないこと、applyがバックアップとレポートを作ること、確認フラグなしでは書き込まないこと、サービス稼働中扱いのapplyを明示フラグなしで拒否すること、レポートへ秘密情報やチャンネル/ロールID、絶対DBパスを出さないことを検証します。

## 手動チェックとの関係

[MANUAL_TEST_CHECKLIST.html](MANUAL_TEST_CHECKLIST.html) は、人間が最終確認をするためのチェックリストです。

通常は次の順で確認します。

1. `pnpm typecheck`
2. `pnpm test`
3. `pnpm smoke-test`
4. 必要に応じて `pnpm smoke-test:live`
5. 変更がDiscord UIやVCイベントに関わる場合だけ、手動チェックリストから該当項目を実行

## 注意

- `pnpm smoke-test` はローカルのインメモリDBだけを使います。
- `pnpm smoke-test:live` は実Discordと実DBを読み取りますが、Discordチャンネル作成、メッセージ送信、残高変更、DB書き込みは行いません。
- `pnpm deploy-commands`、Bot再起動、systemd操作、本番DB変更は別操作です。明示的な合意なしに実行しません。

## CI

GitHub Actions のCIでは、pushとpull requestで次を実行します。

1. `pnpm install --frozen-lockfile`
2. `pnpm typecheck`
3. `pnpm test`
4. `pnpm build`
5. `pnpm smoke-test`
6. 一時SQLite DBに対する `pnpm db-migrate -- --dry-run`
7. 同じ一時SQLite DBに対する `pnpm db-migrate -- --apply --i-understand-this-writes-db`

CIのDB移行確認は一時DBだけを使い、本番DB、実Discord、本番envには触れません。
