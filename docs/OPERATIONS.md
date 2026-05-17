# 運用手順

この文書は `sakaba-master` のセットアップ、デプロイ、復旧確認の手順です。仕様判断の正本は [DESIGN.md](DESIGN.md) です。ホスト移行や運用担当への引き継ぎは [HANDOFF.md](HANDOFF.md) も確認してください。

非技術者の運用者は、まず [OPERATOR_GUIDE.md](OPERATOR_GUIDE.md) を確認してください。この文書は、サーバー上のコマンド、env編集、DBバックアップ、systemd再起動の意味が分かる人、または技術者が使うRUNBOOKです。

## 安全な使い分け

Discord上の日常確認:

- `/admin-config show`、`/admin-reward show`、`/admin-vc list` は [OPERATOR_GUIDE.md](OPERATOR_GUIDE.md) に沿って確認します。
- 管理者操作は理由付きで実行し、残高や履歴をDBで直接直しません。

技術者または手順を理解した担当者が実施する作業:

- `ADMIN_ALLOW_ALL=true` の有効化、解除、env編集
- `NODE_ENV=production` の本番起動確認
- `pnpm deploy-commands`
- `sudo systemctl restart sakaba-master.service`
- SQLite DBのバックアップ、復元、マイグレーション、直接確認

失敗時に共有するもの:

- 実行したコマンド名
- 表示されたエラーの要点
- 実行時刻
- `systemctl is-active` や `journalctl` の秘密情報を含まない範囲の結果
- `handoff-check` やテストレポートのファイル名

共有しないもの:

- Botトークン
- `.env` や本番envの全文
- SQLite DBファイル
- 個人の残高、履歴、凍結理由が見えるスクリーンショット

## 固定パス

このホストでの本番運用パス:

| 用途 | パス |
| --- | --- |
| ソースチェックアウト | `/tank/nas/github/dev/ainoobmenpg/sakaba-master` |
| 本番アプリ | `/tank/projects/prod/sakaba-master` |
| 本番envディレクトリ | `/etc/sakaba-master` |
| 本番envファイル | `/etc/sakaba-master/sakaba-master.env` |
| 本番SQLiteディレクトリ | `/var/lib/sakaba-master` |
| 推奨DB | `/var/lib/sakaba-master/sakaba-master.sqlite` |
| systemd unit | `/etc/systemd/system/sakaba-master.service` |
| service名 | `sakaba-master.service` |

ソースチェックアウトを systemd の `WorkingDirectory` にしません。本番は `/tank/projects/prod/sakaba-master` から起動します。

ローカルパスの `ainoobmenpg` はこのホスト上のディレクトリ名です。GitHub owner は `ainoobmanpg` で、綴りが異なります。

## 環境変数

`.env` と本番envに置く値:

| 変数 | 必須 | 内容 |
| --- | --- | --- |
| `DISCORD_TOKEN` | 必須 | Discord Botトークン。表示、コミット、ログ出力は禁止です。 |
| `CLIENT_ID` | 必須 | DiscordアプリケーションID。 |
| `GUILD_ID` | 必須 | コマンド登録と単一ギルド運用の対象ギルドID。 |
| `DATABASE_PATH` | 必須 | SQLite DBパス。 |
| `APP_NAME` | 任意 | アプリ名。未指定時は `酒場のマスター`。 |
| `BOT_DISPLAY_NAME` | 任意 | Bot表示名。未指定時は `酒場のマスター`。 |
| `ADMIN_ROLE_IDS` | 任意 | 初期管理者ロールID。カンマ区切り。 |
| `ADMIN_ALLOW_ALL` | 任意 | `true` または `1` で全員を管理者扱いにします。開発・テスト用の抜け道です。`NODE_ENV=production` では警告を出して無効化します。 |
| `LOG_CHANNEL_ID` | 任意 | 初期ログチャンネルID。DB設定が優先されます。 |

`.env` は起動補助です。通貨名、ログチャンネル、管理者ロール、VC報酬、レンタルVC価格などの運用値はDB設定を優先します。

## Discord権限

OAuth2 scope:

- `bot`
- `applications.commands`

Gateway Intent:

- `Guilds`
- `GuildMembers`
- `GuildVoiceStates`

Bot権限:

- チャンネルを表示
- メッセージを送る
- 埋め込みリンク
- メッセージ履歴を読む
- チャンネルの管理
- 接続
- 発言
- メンバーを移動

レンタルVCカテゴリでは、Botに少なくとも `チャンネルを表示`、`チャンネルの管理`、`接続`、`発言` を許可します。管理者用テキストチャンネルをBotに作らせる場合は、権限上書きを編集できるよう `チャンネルの管理` が必要です。

## チャンネル準備

推奨チャンネル:

| 種別 | 名前 | 用途 |
| --- | --- | --- |
| テキスト | `酒場のマスターログ` | 送金、VC作成などの公開ログ送信先。 |
| テキスト | `酒場のマスター管理` | 管理者がコマンドを試す場所。`@everyone` から見えないようにします。 |
| VC | `酒場VC` | VC報酬の手動確認用。 |
| カテゴリ | 任意 | レンタルVC作成先。Botに `チャンネルの管理` を付与します。 |

設定コマンド例:

```text
/admin-config log-channel channel:#酒場のマスターログ reason:初期設定
/admin-vc settings reason:初期設定 category:<カテゴリ>
/admin-config admin-roles role1:<管理者ロール> reason:初期設定
```

レンタルVCカテゴリを一時的に使わない、または削除済みカテゴリIDを外す場合は、DBを直接編集せずに次で解除します。

```text
/admin-vc settings-show
/admin-vc settings-clear field:category reason:カテゴリ設定解除
```

`settings-show` で設定済みカテゴリを取得できない警告が出る場合は、カテゴリ削除済みまたはBot権限不足の可能性があります。

`ADMIN_ALLOW_ALL=true` のまま実運用しません。本番ではこの値がtrueでも無効化されるため、初期確認後はSnowflake形式の実管理者ロールを設定して `ADMIN_ALLOW_ALL=false` に戻します。

本番起動時に `NODE_ENV=production` かつ `ADMIN_ALLOW_ALL=true` の場合、Botは起動ログへ強い警告を出し、一時管理モードを無効化します。本番で管理者コマンドを使うには、Discord管理者権限またはDBに保存済みの管理者ロールが必要です。通常運用前に次を確認してください。

```bash
grep -q '^ADMIN_ALLOW_ALL=true$' /etc/sakaba-master/sakaba-master.env && echo 'admin-allow-all-enabled'
grep -q '^ADMIN_ROLE_IDS=[0-9]' /etc/sakaba-master/sakaba-master.env && echo 'admin-role-ids-configured'
```

Discord上では `/admin-config show` でDBに保存済みの管理者ロールと一時管理モードを確認します。開発鯖での調整が終わったら、`/admin-config admin-roles role1:<管理者ロール> reason:本番管理者ロール設定` でDB設定を保存し、envの `ADMIN_ALLOW_ALL=false` へ切り替えてからサービスを再起動します。管理者ロールを空に戻す場合は `/admin-config admin-roles-clear reason:<理由>` を使いますが、本番では一時管理モードに戻れないため、必ずDiscord管理者権限など別の管理経路を確認してから実行します。

## ローカル確認

使う場面:

- コードやドキュメントを変更した後、Discordや本番DBへ触る前に確認します。
- サーバー作業の前に、TypeScript、テスト、ビルドが通ることを見ます。

非技術者向けのローカル導入では、対話式セットアップCLIを使えます。

```bash
pnpm run setup
```

Linux / macOS では `./scripts/setup.sh`、Windows PowerShell では `.\scripts\setup.ps1` も使えます。CLIは `.env` がなければ `.env.example` から作成し、必須項目、Node.js 20以上、pnpm、`pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm build`、`pnpm smoke-test` を確認します。`DISCORD_TOKEN` は入力中も更新サマリにも表示しません。

CLIは安全な初期確認に限定します。`pnpm deploy-commands`、`pnpm start`、`pnpm smoke-test:live`、systemdの作成や再起動、本番env編集、本番SQLite DBの読み書き、`db-migrate --apply`、Discordチャンネル作成、権限変更、Bot招待は自動実行しません。ここから先は、操作の意味を理解している担当者がこのRUNBOOKに沿って進めます。

読み取り専用で不足だけ確認する場合:

```bash
pnpm run setup -- --check-only
```

CIや技術者確認で対話入力を無効にする場合:

```bash
pnpm run setup -- --no-input
```

本番前に危険な自動操作なしで注意点だけ確認する場合:

```bash
pnpm run setup -- --mode production-check
```

`production-check` は `.env` を作成・更新せず、`pnpm install`、`pnpm typecheck`、`pnpm build`、`pnpm smoke-test` も実行しません。確認する注意点は次です。

- `ADMIN_ALLOW_ALL=true`
- `ADMIN_ROLE_IDS` 未設定
- `LOG_CHANNEL_ID` 未設定
- `DATABASE_PATH` が `./sakaba.sqlite`、相対パス、`/tmp` 配下などローカルDB向けに見える状態

この結果は「本番へ進めてよい」という承認ではありません。Developer Portal、Bot招待、ロール順、レンタルVCカテゴリ権限、ログ公開範囲、DBバックアップ、`db-migrate --dry-run`、必要な場合の `pnpm smoke-test:live` は手動で確認します。

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

成功の見方:

- 各コマンドが終了コード0で完了します。
- 失敗した場合は、最初のエラー箇所、実行コマンド、ブランチ名を共有します。

コマンド定義を変更した場合は、ビルド後に `pnpm deploy-commands` を実行します。

```bash
set -a
. ./.env
set +a
pnpm build
pnpm deploy-commands
```

DBスキーマ変更を含む更新では、実DBを扱う前に `db-migrate` のdry-runで未適用マイグレーションと出力予定パスを確認します。

```bash
pnpm db-migrate -- --database /var/lib/sakaba-master/sakaba-master.sqlite --dry-run
```

適用する場合だけ、明示フラグを両方指定します。`db-migrate` はバックアップ、前後スナップショット、比較レポートを作成してからマイグレーションを適用します。systemd停止や再起動は自動実行しません。本番DBらしい `/var/lib/sakaba-master/` 配下へ `--apply` する場合は、`sakaba-master.service` が `active` なら停止して失敗します。

```bash
pnpm db-migrate -- --database /var/lib/sakaba-master/sakaba-master.sqlite --apply --i-understand-this-writes-db
```

稼働中applyを理解して例外的に進める場合だけ、追加で `--allow-running-service` を指定します。通常は先に `sudo systemctl stop sakaba-master.service` と `systemctl is-active sakaba-master.service` で停止を確認します。

サービス起動時にも `schema_migrations` は適用されますが、本番更新では先に上記手順でバックアップと差分確認を残します。起動後はログで重大エラーがないことを確認します。

成功時は登録されたコマンド数が表示されます。現在の実装では `14 commands deployed.` が期待値です。

## 本番更新

使う場面:

- 検証済みの変更を本番アプリへ反映する時に使います。
- 本番Discord、systemd、本番DBへ影響するため、明示的な依頼または合意がある時だけ実施します。

ソースチェックアウトで検証してから、コミット、プッシュ、本番チェックアウトのfast-forwardを行います。

```bash
cd /tank/nas/github/dev/ainoobmenpg/sakaba-master
git status --short --branch
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
git status --short
git add <変更ファイル>
git commit
git push origin main
```

依存関係更新はDependabot PRを入口にします。npm/pnpm依存とGitHub Actionsは週次で確認されます。更新PRでは通常のCIに加えて、必要に応じて次を手元で確認します。

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm smoke-test
pnpm db-migrate -- --database /tmp/sakaba-master.sqlite --dry-run
```

セキュリティ更新を本番へ反映する場合も、Botトークンやenv全文は共有せず、通常の本番更新手順と同じく検証済みコミットだけを反映します。

本番チェックアウト:

```bash
cd /tank/projects/prod/sakaba-master
git status --short --branch
git fetch origin main
git pull --ff-only origin main
pnpm install --frozen-lockfile --prod=false
pnpm typecheck
pnpm test
pnpm build
```

スラッシュコマンド定義を変更した場合:

```bash
set -a
. /etc/sakaba-master/sakaba-master.env
set +a
pnpm deploy-commands
```

成功の見方:

- 登録されたコマンド数が表示されます。現在の実装では `14 commands deployed.` が期待値です。
- Discord上で対象ギルドのスラッシュコマンドが更新されています。
- 失敗した場合は、Discord APIエラー名、実行時刻、変更したコマンド定義を共有します。

サービス再起動:

```bash
sudo systemctl restart sakaba-master.service
```

成功の見方:

- `systemctl is-active sakaba-master.service` が `active` です。
- `journalctl` に Discord ready が出ています。
- 再起動前のプロセスに `shutdown signal received` と `graceful shutdown complete` が出ています。
- 失敗した場合は、env全文ではなく、サービス状態とエラー行だけを共有します。

## 検証

使う場面:

- 本番更新、起動、再起動、移行、切り戻しの後に使います。
- Discord上の症状だけで判断せず、systemd、ログ、DBファイルの存在を確認します。

```bash
systemctl is-active sakaba-master.service
systemctl show sakaba-master.service -p FragmentPath -p ExecStart -p WorkingDirectory -p ActiveState -p SubState
journalctl -u sakaba-master.service -n 80 --no-pager
test -f /var/lib/sakaba-master/sakaba-master.sqlite
```

期待値:

- service が `active`
- `WorkingDirectory=/tank/projects/prod/sakaba-master`
- `ExecStart` が `node dist/index.js`
- ログに Discord ready が出ている
- SQLite DB が `/var/lib/sakaba-master` にある

## DBバックアップ

実DBを扱う前にバックアップします。

使う場面:

- DBスキーマ変更、移行、復元、切り戻し、残高や履歴の調査前に使います。
- DBを直接編集する前提ではなく、監査ログと取引履歴を壊さないための保全です。

スキーマ更新を含む通常作業では、まず `pnpm db-migrate -- --dry-run` を実行し、適用時は `--apply --i-understand-this-writes-db` でバックアップと比較レポートを残します。手動で追加バックアップだけを取りたい場合は次の `.backup` 手順を使います。

```bash
mkdir -p /var/lib/sakaba-master/backups
sqlite3 /var/lib/sakaba-master/sakaba-master.sqlite ".backup '/var/lib/sakaba-master/backups/sakaba-master.$(date -u +%Y%m%dT%H%M%SZ).sqlite'"
```

WAL運用では、DBファイルだけでなく `-wal` と `-shm` の存在も考慮します。アプリ停止中でない場合は SQLite の `.backup` を優先します。

バックアップや復元の前後では、読み取り専用のスナップショットを残して件数と合計を比較します。

```bash
pnpm handoff-check -- --database /var/lib/sakaba-master/sakaba-master.sqlite --json reports/handoff-before.json
```

`pnpm handoff-check` は `guild_settings`、残高合計、取引件数、監査ログ件数、レンタルVC状態件数、active VC報酬セッション数を確認します。稼働譲渡、DB復元、切り戻しの詳細な順序は [HANDOFF.md](HANDOFF.md) に従います。

成功の見方:

- バックアップファイルが作成されています。
- `handoff-check` が読み取り専用で完了し、件数や合計に想定外の変化がありません。
- 失敗した場合は、バックアップ対象DB、出力先、エラー行を共有します。DBファイルそのものは貼りません。

## 復旧とトラブルシュート

### コマンド登録が Discord API で失敗する

`APPLICATION_COMMAND_OPTIONS_REQUIRED_INVALID` が出る場合、required option が optional option より後ろにあります。`tests/discord-commands.test.ts` を更新し、`pnpm test` で検出できる状態にします。

### レンタルVC作成が失敗して返金される

レンタルVCカテゴリでBotに `チャンネルの管理` があるか確認します。カテゴリは `/admin-vc settings category:<カテゴリ>` で設定します。

### ログチャンネルへ送信されない

`/admin-config show` でログチャンネルIDを確認し、Botにチャンネル閲覧と送信権限があるか確認します。送信失敗時もDBの監査ログを正とします。

`/admin-config log-channel` は送信可能なテキストチャンネルだけ保存します。VC、カテゴリ、Botに送信権限がないチャンネルは拒否されます。保存済みチャンネルが削除された、または一時的に取得できない場合でも、送金などDB操作済みのコマンドは失敗扱いにしません。

### レンタルVCのDiscordチャンネル削除に失敗する

レンタルVCの期限切れ、無人削除、所有者削除、管理者削除でDiscordチャンネル削除に失敗した場合も、DB上のレンタルVC状態と `rental_voice_events` を正として残します。削除失敗は `discord_delete_failed` イベントに記録され、`channel_id` が残っている削除済みレンタルVCは定期メンテナンスで再試行されます。

権限を直した後、すぐ確認したい場合は `/admin-maintenance run reason:レンタルVC削除再試行` を実行します。成功すると `discord_delete_succeeded` イベントが記録され、再試行対象から外れます。

### VC報酬が付与されない

次を確認します。

- 1人VCではない
- AFKチャンネルではない
- self mute / self deaf ではない
- 対象ユーザーが財布または銀行凍結中ではない
- 除外VC、除外ロールに該当していない
- Botに `GuildVoiceStates` intent がある

対象/除外VCやロールは `/admin-reward show` で確認し、必要に応じて `/admin-reward set` または `/admin-reward clear field:<対象> reason:<理由>` で調整します。

日次上限はJST 0:00区切りです。UTC日付ではなく日本時間の日付で `voice_reward_grants.window_key` が集計されます。

### 本番envを確認したい

トークンを含むため、envファイルの中身は表示しません。安全な確認だけにします。

```bash
ls -l /etc/sakaba-master/sakaba-master.env
wc -l /etc/sakaba-master/sakaba-master.env
grep -q '^ADMIN_ALLOW_ALL=true$' /etc/sakaba-master/sakaba-master.env && echo 'admin-allow-all-enabled'
```
