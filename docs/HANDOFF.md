# 稼働譲渡・DB移行手順

この文書は `sakaba-master` を別ホストへ移す、または運用担当へ引き継ぐときの手順です。仕様判断の正本は [DESIGN.md](DESIGN.md) です。

ここでの「引き渡し」は、この `HANDOFF.md` を正とします。別名の `HANDOVER.md` は作りません。非技術者の運用者は、まずこの冒頭チェックと [OPERATOR_GUIDE.md](OPERATOR_GUIDE.md)、[SECURITY.md](SECURITY.md) を確認してください。

## 引き渡しチェック

受け渡すもの:

- DiscordアプリまたはBotを管理できる権限
- GitHubリポジトリの必要な権限
- 運用者向けの [OPERATOR_GUIDE.md](OPERATOR_GUIDE.md)
- コマンド一覧の [COMMANDS.md](COMMANDS.md)
- 技術者向けの本番env配置場所、DB配置場所、systemd service名
- `handoff-check` の前後レポート名

渡してはいけないもの:

- Botトークン
- `.env` や本番envの全文
- SQLite DB、DBバックアップ、`-wal`、`-shm`
- 個人の残高、取引履歴、凍結理由、管理者操作ログ
- Discord ID一覧、ロールID一覧、チャンネルID一覧を公開場所へ貼ったもの

非技術者が確認する項目:

- `/admin-config show` で通貨名、ログチャンネル、管理者ロール、一時管理モードを見る。
- `/admin-reward show` でVC報酬設定を見る。
- `/admin-vc list` でレンタルVCの状態を見る。
- ログチャンネルが見せてよい範囲だけに公開されていることを確認する。
- 旧環境と新環境で同じBotが同時に動いていないことを担当者へ確認する。

技術者に依頼する項目:

- Botトークンの再発行とenv差し替え
- DBバックアップ、復元、`handoff-check`
- `pnpm typecheck`、`pnpm test`、`pnpm build`
- `pnpm deploy-commands`
- systemdの停止、起動、再起動
- DBマイグレーションや切り戻し

移行後チェック:

- 旧環境のBotが停止しています。
- 新環境のBotだけが起動しています。
- Discord上で `/admin-config show` が使えます。
- ログチャンネル、管理者ロール、レンタルVCカテゴリが想定どおりです。
- 残高合計、取引件数、監査ログ件数、レンタルVC状態件数が移行前後で想定外に変わっていません。

止めて相談する目安:

- 旧環境を止めたか確認できません。
- `ADMIN_ALLOW_ALL=true` のまま通常運用しようとしています。
- Botトークン、env全文、DB、個人情報を公開場所へ貼ってしまいました。
- 残高や履歴を直接DBで直したいと言われました。

## 基本方針

- 同じDiscordサーバー・同じBotを移す場合は、DBとenvを引き継げます。
- 新旧環境で同じBotを同時起動しません。旧環境停止を確認してから新環境を起動します。
- 失敗時は新環境を停止してから旧環境を戻します。
- DBの整合性確認は `pnpm handoff-check`、実Discordの読み取り確認は `pnpm smoke-test:live` を使います。
- Botトークン、env全文、実DB、個人情報をチャットやIssueへ貼り付けません。

## 移行できる範囲

同一Discordサーバー・同一Botでは、次の状態を引き継げます。

- `guild_settings`
- 財布、銀行残高
- 取引履歴
- 管理者監査ログ
- VC報酬セッションと付与履歴
- レンタルVCの状態履歴

別Discordサーバー、別Bot、別Discordアプリへ移す場合は、そのまま移行できません。`guild_id`、`user_id`、`channel_id`、`role_id`、登録済みスラッシュコマンド、ログチャンネル、レンタルVCカテゴリは移行先で意味が変わります。必要な場合は別タスクとして、ID対応表、残高移行方針、`migration_import` 取引、監査ログの残し方を設計してから実施します。

## 譲渡前チェック

担当者同士で次を確認します。

- Discordアプリ所有権またはBot管理権限を移管済み。
- Botトークンの再発行要否を決めている。再発行した場合、旧環境のenvは更新または停止する。
- GitHubリポジトリの読み取り、デプロイ、Issue/PR操作に必要な権限がある。
- Discordサーバー管理者権限、Bot招待権限、対象ギルドIDを確認済み。
- `/admin-config show` 相当の設定、ログチャンネル、管理者ロール、レンタルVCカテゴリを把握している。
- 新環境に Node.js 20、pnpm、SQLiteバックアップ手段、systemd等の起動管理がある。
- `ADMIN_ALLOW_ALL=true` は一時復旧用に限定し、常用しない。

## 移行前スナップショット

本番DBを直接開く前に、読み取り専用のスナップショットを残します。

```bash
pnpm handoff-check -- --database /var/lib/sakaba-master/sakaba-master.sqlite --json reports/handoff-before.json
```

`DATABASE_PATH` を読み込める環境では `--database` を省略できます。

```bash
set -a
. /etc/sakaba-master/sakaba-master.env
set +a
pnpm handoff-check -- --json reports/handoff-before.json
```

`handoff-check` はSQLiteを `readonly: true, fileMustExist: true` で開き、DBへ書き込みません。出力にはBotトークンやenv全文を含めません。チャンネルID、ロールIDは設定有無や件数に丸めます。

確認項目:

- `schema_migrations` の適用状況
- `guild_settings` のギルド数と安全な設定値
- `wallets` と `bank_accounts` の件数、合計、凍結件数
- `transactions` の件数
- `admin_audit_logs` の件数
- `rental_voice_channels.status` 別件数
- `rental_voice_events` の件数
- `voice_reward_sessions` のactive件数

## 稼働中バックアップ

スキーマ更新を伴う移行や更新では、まず `db-migrate` のdry-runで未適用マイグレーションと出力予定パスを確認します。既定はdry-runで、DB書き込み、バックアップ作成、マイグレーション適用は行いません。

```bash
pnpm db-migrate -- --database /var/lib/sakaba-master/sakaba-master.sqlite --dry-run
```

適用する場合は、明示フラグを両方指定します。スクリプトは本体DBへ書き込む前にSQLite backup APIでバックアップを作成し、前後スナップショットと比較レポートを `reports/db-migrate` に保存します。本番DBらしい `/var/lib/sakaba-master/` 配下へ `--apply` する場合は、`sakaba-master.service` が `active` なら停止して失敗します。

```bash
pnpm db-migrate -- --database /var/lib/sakaba-master/sakaba-master.sqlite --apply --i-understand-this-writes-db
```

`--backup-dir` と `--reports-dir` で出力先を変更できます。`db-migrate` はsystemd停止、起動、再起動を自動実行しません。二重起動防止や停止時間の判断は作業者が行います。

稼働中applyを理解して例外的に進める場合だけ `--allow-running-service` を追加します。通常の移行では、先に旧環境または対象サービスを停止し、`systemctl is-active` が `inactive` であることを確認します。

Botを止めずにバックアップする場合は、SQLiteの `.backup` を使います。WAL運用ではDBファイルだけをコピーしないでください。

```bash
mkdir -p /var/lib/sakaba-master/backups
sqlite3 /var/lib/sakaba-master/sakaba-master.sqlite ".backup '/var/lib/sakaba-master/backups/sakaba-master.$(date -u +%Y%m%dT%H%M%SZ).sqlite'"
```

この手動 `.backup` は、緊急時、スクリプト実行前の追加保全、またはバックアップファイルを個別に確認したい場合の手順です。

バックアップ後、バックアップファイルに対して読み取り確認を行います。

```bash
pnpm handoff-check -- --database /var/lib/sakaba-master/backups/<backup-file>.sqlite --json reports/handoff-backup.json
```

## 停止中バックアップ

停止時間を取れる場合は、旧環境のBotを止めてからバックアップします。

```bash
sudo systemctl stop sakaba-master.service
systemctl is-active sakaba-master.service
sqlite3 /var/lib/sakaba-master/sakaba-master.sqlite ".backup '/var/lib/sakaba-master/backups/sakaba-master.stopped.$(date -u +%Y%m%dT%H%M%SZ).sqlite'"
```

`systemctl is-active` が `inactive` であることを確認してから新環境の起動へ進みます。

## 新環境への復元

新環境では、envとDBを配置してから読み取り確認を行います。env全文は表示しません。

```bash
test -f /etc/sakaba-master/sakaba-master.env
test -f /var/lib/sakaba-master/sakaba-master.sqlite
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm handoff-check -- --database /var/lib/sakaba-master/sakaba-master.sqlite --json reports/handoff-after-restore.json
```

`handoff-before.json` と `handoff-after-restore.json` で、残高合計、取引件数、監査ログ件数、レンタルVC状態件数、active VC報酬セッション数が意図せず変わっていないことを確認します。

## 新環境起動と確認

旧環境が停止していることを再確認してから新環境を起動します。

```bash
systemctl is-active sakaba-master.service
sudo systemctl start sakaba-master.service
systemctl is-active sakaba-master.service
journalctl -u sakaba-master.service -n 80 --no-pager
```

停止または再起動時は、ログに `shutdown signal received` と `graceful shutdown complete` が出ていることを確認します。これによりメンテナンスinterval停止、Discord client切断、SQLite DB close が実行されたことを追えます。

DiscordとDBの読み取り確認を行います。

```bash
set -a
. /etc/sakaba-master/sakaba-master.env
set +a
pnpm smoke-test:live -- --html reports/smoke-test-live.html
pnpm handoff-check -- --json reports/handoff-after-live.json
```

`smoke-test:live` はBot参加、登録済みスラッシュコマンド、ログチャンネル取得などを確認します。DB件数や残高合計の比較は `handoff-check` を使います。

## 切り戻し

新環境で起動や確認に失敗した場合は、新環境を停止してから旧環境を戻します。

```bash
sudo systemctl stop sakaba-master.service
systemctl is-active sakaba-master.service
```

新環境停止を確認した後、旧環境で起動します。

```bash
sudo systemctl start sakaba-master.service
systemctl is-active sakaba-master.service
journalctl -u sakaba-master.service -n 80 --no-pager
```

切り戻し後も読み取り確認を残します。

```bash
pnpm handoff-check -- --database /var/lib/sakaba-master/sakaba-master.sqlite --json reports/handoff-rollback.json
```

## 作業後メモ

IssueやPRへ残す場合は、秘密情報を含めずに次だけを記録します。

- 使用したバックアップファイル名または作成時刻
- `handoff-check` のJSONレポート名
- `pnpm typecheck`、`pnpm test`、`pnpm build`、必要に応じて `pnpm smoke-test:live` の結果
- 新旧環境の二重起動を避けたこと
- 切り戻し要否と、切り戻した場合の時刻
