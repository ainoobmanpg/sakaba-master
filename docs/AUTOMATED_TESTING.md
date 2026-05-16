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
