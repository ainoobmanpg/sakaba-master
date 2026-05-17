# 内部設計メモ

この文書は実装を読むための補助資料です。仕様判断の正本は [DESIGN.md](DESIGN.md) です。

## ソース構成

```text
src/
  config.ts                    環境変数読み込み
  index.ts                     Discord client、DB、サービス起動
  deploy-commands.ts           ギルド向けスラッシュコマンド登録
  db/
    database.ts                better-sqlite3 初期化
    migrations.ts              schema_migrations と段階的スキーマ更新
    schema.ts                  SQLiteスキーマ
    rows.ts                    DB行型
  discord/
    commands.ts                SlashCommandBuilder 定義
    handlers.ts                コマンドハンドラ
    maintenance.ts             定期処理
    permissions.ts             管理者判定
    replies.ts                 ephemeral返信とログ送信
    voice-state-rewards.ts     VoiceStateイベントと報酬セッション処理
  services/
    economy-service.ts         財布、銀行、取引、凍結、監査ログ
    rental-voice-service.ts    レンタルVC作成、延長、削除、イベント
    settings-service.ts        ギルド設定、VC報酬設定、レンタルVC設定
    voice-reward-service.ts    VC報酬条件、日次上限、付与
  shared/
    errors.ts                  DomainError と入力検証
    json.ts                    JSON変換ヘルパ
    time.ts                    時刻ヘルパ
```

## 起動時の流れ

1. `loadConfig()` が `.env` または本番envから必須値を読む。
2. `openDatabase()` がSQLiteを開き、`applySchema()` でテーブルを作成し、`applyMigrations()` で未適用マイグレーションを実行する。
3. `SettingsService.bootstrapGuild()` が対象ギルドの初期設定行を作る。
4. Discord client を作り、コマンドハンドラ、VC報酬トラッカー、メンテナンスタスクを組み立てる。
5. `clientReady` 後に `MaintenanceTasks.start()` を開始する。

## DBとマイグレーション

スキーマ適用は `CREATE TABLE IF NOT EXISTS` で初期テーブルをそろえた後、`schema_migrations` に未登録のマイグレーションを順番に実行します。

運用上の意味:

- 新規DBは起動時に作成できます。
- 既存DBは初期スキーマをbaseline扱いし、追加インデックスや制約をマイグレーションで適用します。
- 残高や履歴の意味を変える構造変更は別タスクとしてバックアップ、dry-run、整合性検証を行います。
- 手動SQLで残高を直接更新しません。残高変更はサービス層を通し、必ず履歴を残します。

## 重要な不変条件

- 財布と銀行の残高は0以上の整数です。
- 通貨残高に影響する操作は必ず `transactions` に残します。
- 管理者操作は必ず `admin_audit_logs` に残します。
- 通貨名は取引作成時点の `currency_name_snapshot` に保存します。
- 取消、返金、補填は元履歴を消さず、新しい履歴として表現します。
- Discord API へのログ送信やチャンネル削除に失敗しても、DB上の監査ログとイベントを正とします。管理者操作のDiscordログ送信結果は、成功時のチャンネルID/メッセージIDまたは失敗概要として監査ログへ関連付けます。
- active なVC報酬セッションは `guild_id + user_id` ごとに1件だけです。

## 経済サービス

`EconomyService` は次を担当します。

- 財布、銀行アカウントの自動作成
- 残高確認
- 管理者による付与、減算、上書き
- ユーザー間送金
- 預け入れ、引き出し
- 財布、銀行、全体凍結
- 取引履歴と監査ログ作成
- 管理者向け履歴、監査ログ、凍結状態の読み取り

管理者操作には理由が必須です。`adminAdjust()`、`freeze()`、`unfreeze()` はDBトランザクション内で状態更新と監査ログ作成をまとめます。

## VC報酬

`VoiceStateRewardTracker` はDiscordのVoiceStateからactive sessionを開始、終了します。`MaintenanceTasks` は60秒ごとにactive sessionをcheckpointします。

報酬対象外:

- 凍結中
- AFKチャンネル
- 1人VC
- self mute
- self deaf
- 除外VC
- 除外ロール
- 対象VC/対象ロールが設定されていて条件を満たさない場合

`VoiceRewardService` は `eligible_seconds` を積み上げ、設定間隔ごとの報酬とJST基準の日次上限を計算します。付与時は `wallets`、`transactions`、`voice_reward_grants`、`voice_reward_sessions` を同一トランザクションで更新します。

## レンタルVC

`RentalVoiceService` は作成時支払い方式を実装します。

流れ:

1. `/vc-rent` で `startCreationPayment()` を呼び、財布から作成価格を引き、`rental_voice_purchase` を作る。
2. Discordチャンネル作成に成功したら `completeCreation()` で `active` にする。
3. Discordチャンネル作成に失敗したら `failCreationAndRefund()` で返金取引を作る。
4. `/vc-extend` または `/admin-vc extend` で延長する。管理者延長でも延長価格は所有者の財布から支払われる。
5. 所有者、管理者、期限切れ、無人判定で削除状態へ移す。

`rental_voice_channels.status` は履歴として残します。削除済み行を物理削除しません。

`VoiceStateRewardTracker` はレンタルVCの在室状態も監視します。active なレンタルVCが空になったら `last_empty_at` を設定し、誰かが戻ったら解除します。

## メンテナンス

`MaintenanceTasks.runOnce()` は次を処理し、手動実行時は件数を返します。

- VC報酬checkpoint対象セッション数
- 期限切れレンタルVC削除数
- 無人レンタルVC削除数

`/admin-maintenance run` はこの処理を手動で呼びます。定期処理の復旧補助であり、人工的に報酬を発生させるテスト専用コマンドではありません。

`runOnce()` 実行中に次の実行が重なった場合、後続実行はスキップして件数0を返します。

## テスト方針

| テスト | 対象 |
| --- | --- |
| `tests/economy.test.ts` | 残高、銀行、送金、凍結、監査ログ |
| `tests/voice-reward.test.ts` | VC報酬条件、JST日次上限、checkpoint |
| `tests/rental-voice.test.ts` | レンタルVC支払い、返金、延長、削除、無人検知、メンテナンス |
| `tests/permissions.test.ts` | 管理者判定、`ADMIN_ALLOW_ALL` |
| `tests/discord-commands.test.ts` | コマンド名、subcommand、Discord option ordering |
| `tests/admin-commands.test.ts` | 管理者コマンド入力検証 |
| `tests/database-migrations.test.ts` | 新規DB/既存DB想定のマイグレーション |

コマンド定義を変更した場合は、`tests/discord-commands.test.ts` に期待するコマンドやsubcommandを追加し、required option ordering の検証を維持します。
