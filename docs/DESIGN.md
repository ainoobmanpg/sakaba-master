# 酒場のマスター 設計仕様

酒場のマスターは、Discordサーバー内の経済管理、VC報酬、レンタルVC施設管理を扱うBotです。

この文書は、初回実装で `/goal` に渡して自走できる粒度の正本仕様です。初回完成物には、経済、銀行、送金、履歴、凍結、VC報酬、レンタルVC、管理者コマンド、監査ログを含めます。最優先事項は監査性です。

## 関連ドキュメント

- [../README.md](../README.md): リポジトリ入口、ローカル開発、ドキュメント一覧。
- [OPERATOR_GUIDE.md](OPERATOR_GUIDE.md): 非技術者の運用者向けの最初に読む案内。
- [COMMANDS.md](COMMANDS.md): Discordスラッシュコマンドの運用リファレンス。
- [OPERATIONS.md](OPERATIONS.md): 環境変数、Discord権限、チャンネル準備、本番デプロイ、復旧確認。
- [ARCHITECTURE.md](ARCHITECTURE.md): 実装構成、サービス責務、DBと不変条件。
- [SECURITY.md](SECURITY.md): 秘密情報、スクリーンショット、漏洩時の一次対応。

## 前提

- リポジトリ名は `sakaba-master` とする。
- 初回は単一ギルド運用を前提にする。
- DBスキーマは `guild_id` を持ち、将来の複数ギルド運用へ拡張可能にする。
- 村人Aとは別BOT、別DB、別Discord権限で運用する。
- 起動時に `schema_migrations` を確認し、既存DBは初期スキーマをbaseline扱いして継続利用できるようにする。
- Web管理画面は初回範囲外とし、管理はDiscordスラッシュコマンド、ボタン、モーダルで行う。
- コマンド名は英語、表示文言は日本語にする。
- 個人情報、残高、履歴、管理者操作結果を含む返信は原則 ephemeral にする。
- BOT表示名、通貨名、価格、報酬額はDB設定で変更可能にする。
- 初期通貨表示名は `ゴールド` とする。
- 金額は整数で扱い、負数残高は禁止する。

## 技術スタック

初回実装のスタックは次で固定する。

- Node.js 20
- TypeScript
- discord.js v14
- better-sqlite3
- pnpm
- Vitest

`.env` は起動に必要な秘密情報と単一ギルド起動補助に限定し、運用値はDB設定を優先する。

## 目的

酒場のマスターは、サーバー内の経済活動をDiscord上で扱いやすくし、VC利用に連動した報酬やレンタルVCの購入、作成、削除を管理します。

管理者から見ると、次の導線を提供します。

- メンバーの財布と銀行残高を確認する
- 残高の付与、減算、上書き、凍結を行う
- 送金や残高変更の履歴を追う
- VC浮上ボーナスの条件と金額を設定する
- レンタルVCの価格、期限、削除条件を設定する
- 問題発生時に監査ログから操作履歴を確認する
- 定期処理の復旧補助として、VC報酬チェックとレンタルVC削除処理を手動実行する

## 村人Aとの分離理由

村人Aは応募プロフィール、面接記録、合否操作を扱うBotです。酒場のマスターは通貨残高、送金、VC報酬、VC作成など、継続的な経済状態を扱います。

この2つを分ける理由は次の通りです。

- 保存する個人情報と経済ログの性質が異なる。
- 必要なDiscord権限が異なる。
- 障害時の影響範囲を分けられる。
- 経済操作は監査と復旧が重要で、応募管理とは運用者が異なる可能性がある。
- 将来どちらか一方だけを停止、再起動、移行しやすい。

## 実装対象

初回実装では次をすべて含める。

- 財布残高
- 銀行残高
- ユーザー間送金
- 取引履歴
- 財布、銀行、経済機能全体の凍結
- VC浮上ボーナス
- レンタルVC作成、延長、削除
- 管理者コマンド
- 管理者操作監査ログ
- Discordログチャンネル出力

初回範囲外:

- 既存DB移行
- Web管理画面
- 銀行利息
- 送金手数料
- 引き出し回数制限
- 管理者によるロール単位送金
- レンタルVC所有者によるメンバー切断権限

## 監査方針

通貨残高に影響する操作は、必ず `transactions` に記録する。残高だけを更新して履歴を残さない実装は禁止する。

管理者操作は、通貨残高に影響しない設定変更やVC管理も含めて必ず `admin_audit_logs` に記録する。

取消、返金、補填、移行補正は履歴削除や上書きで表現せず、新しい逆向き取引として記録する。元履歴は削除しない。

Discordチャンネル作成、権限変更、通知送信など外部API操作が支払い後に失敗した場合は、失敗内容をログに残し、必要な返金取引を作成する。支払い取引と返金取引は `related_entity_type` と `related_entity_id` で関連付ける。

通貨名を変更しても過去履歴の表示が変わらないように、取引作成時点の表示名を `currency_name_snapshot` に保存する。

## 機能仕様

### 財布

メンバーごとの即時利用可能残高を管理する。

- 残高確認
- 管理者による付与、減算、上書き
- ユーザー間送金
- 残高不足チェック
- 凍結中の利用制限
- すべての増減を取引履歴へ記録

管理者の減算と上書きでも負数残高は禁止する。残高変更時は変更前後の値を監査ログに残す。

### 銀行

財布とは別に、預金用の銀行残高を管理する。

- 預け入れ
- 引き出し
- 管理者による調整
- 銀行口座単位の凍結
- 財布と銀行間の移動履歴

初回実装では利息、手数料、引き出し制限を実装しない。

### 送金

メンバー同士で `ゴールド` を送れるようにする。

- 送金元、送金先、金額、理由を保存する
- 送金元の残高不足を拒否する
- 凍結中の送金を拒否する
- 負数、0、自己送金を拒否する
- Botや管理者による代理送金を区別して記録する
- 取消や補填は新しい逆向き取引として記録し、元履歴は消さない

送金成功時は、送金者へ ephemeral で結果を返し、受取人へDMで通知する。受取人がDMを拒否している、またはDiscord API送信に失敗した場合でも、送金DB処理はロールバックしない。公開ログは設定されたログチャンネルへ送る。

### 履歴

通貨残高に影響する操作は必ず `transactions` に記録する。

- `transfer`
- `bank_deposit`
- `bank_withdraw`
- `admin_grant`
- `admin_deduct`
- `admin_set`
- `voice_reward`
- `rental_voice_purchase`
- `rental_voice_extend`
- `refund`
- `compensation`
- `migration_import`
- `freeze_adjustment`

一般ユーザーは自分に関係する履歴のみ閲覧できる。管理者は対象ユーザー、期間、取引種別、関連エンティティで検索できる。

履歴表示では、送金元、送金先、財布差分、銀行差分、ユーザーから見た入出金方向、実行元を確認できるようにする。

### 凍結

不正利用、調査、運用上の理由でアカウントを凍結できる。

- 財布のみ凍結
- 銀行のみ凍結
- 経済機能全体の凍結
- 凍結理由、実行者、開始日時、解除日時を保存する
- 凍結中でも管理者による履歴閲覧と残高確認は可能にする

凍結中は送金、預入、引出、VC報酬付与、レンタルVC購入、延長を拒否する。凍結解除後のVC報酬の遡及付与はしない。

### VC浮上ボーナス

メンバーがVCに参加している時間に応じて通貨を付与する。

初期値:

- 30分ごとに150ゴールド
- 1日の上限は600ゴールド
- 上限単位は日次、区切りはJST 0:00

報酬対象外:

- 凍結中のユーザー
- AFKチャンネル滞在
- 1人VC
- 自分がミュート中
- 自分がスピーカーミュート中
- 除外VC
- 除外ロールを持つユーザー

管理者コマンドで間隔、金額、日次上限、対象VC、除外VC、対象ロール、除外ロールを変更可能にする。対象/除外VCとロールはDiscord UIで選択して設定し、解除操作は理由付きで監査ログに残す。

実装時は `GuildVoiceStates` イベントで入退室を検知し、セッション単位で集計する。Bot再起動後もDB上の active session から破綻なく再開する。報酬付与時は `transactions` と `voice_reward_grants` を同一DBトランザクション内で作成する。

### レンタルVC

レンタルVCは初回実装では「作成時支払い方式」のみ有効にする。

- ユーザーが `/vc-rent` でVC作成時に金額を支払う
- 作成されたVCに期限を設定する
- `/vc-extend` で追加支払いと期限延長を行う
- `/vc-delete` で所有者が自分のレンタルVCを削除できる
- 管理者は `/admin-vc` で削除、無償延長、所有者変更、設定変更を行える

時間先買い方式はDB拡張余地として `rental_voice_credits` を残すが、初回コマンド導線からは外す。

レンタルVCの削除理由:

- 期限切れ
- 所有者削除
- 管理者削除
- 一定時間無人
- 延長失敗

VC作成時に支払い後、Discordチャンネル作成に失敗した場合は返金取引を作成する。ログチャンネル未設定または通知失敗でもコマンド自体は失敗扱いにせず、DB監査ログを正とする。

作成されたVCの所有者には、閲覧、接続、発言など利用に必要な権限だけを明示付与する。チャンネル管理、削除、名前変更、メンバー管理などはDiscord権限では渡さず、BotコマンドとDB監査ログを正とする。

期限切れ、無人、所有者、管理者による削除でDiscordチャンネル削除に失敗した場合は、削除済み状態と失敗イベントをDBへ残し、定期メンテナンスで再試行できる状態を維持する。元履歴やイベントは削除しない。

管理者によるレンタルVC延長は、救済や運用調整のための無償延長として扱う。所有者の財布残高は減らさず、残高不足や財布凍結で拒否しない。延長理由、課金なしであること、対象レンタルVCは `admin_audit_logs` と `rental_voice_events` に残す。

### VC切断

初回実装では、レンタルVC所有者によるメンバー切断権限は無効にする。

管理者による切断、移動を実装する場合は `/admin-vc` から行い、操作を `admin_audit_logs` と `rental_voice_events` に残す。

### ログ

保存するログ:

- 通貨取引ログ
- 管理者操作ログ
- VC作成、延長、削除ログ
- VC浮上ボーナス付与ログ
- エラー、権限不足、Discord API失敗ログ

Discordのログ出力先チャンネルは `/admin-config` で設定する。ログチャンネル未設定時もコマンド本体は失敗させず、DBログを残す。

## Discord UI仕様

### 共通方針

- コマンド名は英語にする。
- 表示文言、エラー文言、確認文言は日本語にする。
- 個人残高、履歴、管理者操作結果は ephemeral で返す。
- 権限不足、残高不足、凍結中、入力不正は日本語で理由を返す。
- 管理者操作には理由入力を必須にする。
- 送金やVC作成の公開ログは、設定されたログチャンネルへ送る。

### ユーザー向けコマンド

- `/balance` 残高確認
- `/bank` 銀行残高、預け入れ、引き出し
- `/pay` 送金
- `/history` 自分の履歴確認
- `/vc-rent` レンタルVC作成
- `/vc-extend` レンタルVC延長
- `/vc-delete` 自分のレンタルVC削除

### 管理者向けコマンド

- `/admin-balance` 残高確認、付与、減算、上書き
- `/admin-freeze` 凍結、解除、凍結状態確認
- `/admin-history` 取引履歴検索、管理者操作監査ログ検索
- `/admin-vc` VC一覧、状態確認、設定、削除、延長、所有者変更
- `/admin-reward` VC浮上ボーナス設定確認、更新
- `/admin-maintenance` 期限切れ/無人レンタルVC削除とVC報酬チェックの手動実行
- `/admin-config` 通貨名、ログチャンネル、管理者ロール、`ADMIN_ALLOW_ALL` 状態などの設定確認、更新

管理者判定はDB設定の管理者ロールを基本にし、必要に応じてDiscord権限も確認する。

## DB方針

SQLiteを使用する。better-sqlite3 で同期トランザクションを使い、残高更新と履歴作成を同一DBトランザクションにまとめる。

共通ルール:

- `schema_migrations(version, name, applied_at)` で適用済みマイグレーションを記録する。
- `guild_id + user_id` 系テーブルにはユニーク制約を置く。
- 残高カラムは整数、0以上をDB制約とアプリケーション検証の両方で保証する。
- 日時はISO 8601文字列またはUnixミリ秒のどちらかに統一する。
- JSONカラムは文字列として保存し、入出力時に型付きで検証する。
- 外部API失敗、返金、補填の関連付けには `related_entity_type`, `related_entity_id` を使う。

### テーブル

`guild_settings`

サーバー単位の設定を保存する。

- `guild_id`
- `app_name`
- `bot_display_name`
- `currency_name`
- `log_channel_id`
- `admin_role_ids_json`
- `created_at`
- `updated_at`

`wallets`

メンバーの財布残高を保存する。

- `guild_id`
- `user_id`
- `balance`
- `is_frozen`
- `freeze_reason`
- `created_at`
- `updated_at`

制約:

- unique: `guild_id`, `user_id`
- check: `balance >= 0`

`bank_accounts`

メンバーの銀行残高を保存する。

- `guild_id`
- `user_id`
- `balance`
- `is_frozen`
- `freeze_reason`
- `created_at`
- `updated_at`

制約:

- unique: `guild_id`, `user_id`
- check: `balance >= 0`

`transactions`

通貨残高の増減履歴を保存する。

- `id`
- `guild_id`
- `type`
- `from_user_id`
- `to_user_id`
- `wallet_delta`
- `bank_delta`
- `amount`
- `currency_name_snapshot`
- `reason`
- `actor_user_id`
- `source`
- `related_entity_type`
- `related_entity_id`
- `created_at`

`account_freezes`

凍結履歴を保存する。

- `id`
- `guild_id`
- `user_id`
- `target`
- `reason`
- `frozen_by`
- `unfrozen_by`
- `frozen_at`
- `unfrozen_at`

`voice_reward_settings`

VC浮上ボーナス設定を保存する。

- `guild_id`
- `interval_minutes`
- `reward_amount`
- `cap_amount`
- `cap_window`
- `eligible_channel_ids_json`
- `excluded_channel_ids_json`
- `eligible_role_ids_json`
- `excluded_role_ids_json`
- `updated_at`

初期値:

- `interval_minutes = 30`
- `reward_amount = 150`
- `cap_amount = 600`
- `cap_window = daily`

`voice_reward_sessions`

VC滞在セッションを保存する。

- `id`
- `guild_id`
- `user_id`
- `voice_channel_id`
- `joined_at`
- `last_checked_at`
- `left_at`
- `eligible_seconds`
- `rewarded_amount`
- `status`
- `created_at`
- `updated_at`

制約:

- active session は `guild_id`, `user_id` ごとに1件だけ許可する。

`voice_reward_grants`

実際に付与したVC報酬を保存する。

- `id`
- `guild_id`
- `user_id`
- `session_id`
- `transaction_id`
- `amount`
- `window_key`
- `granted_at`

`rental_voice_settings`

レンタルVCの価格と期限設定を保存する。

- `guild_id`
- `purchase_mode`
- `price_amount`
- `duration_minutes`
- `extension_price_amount`
- `extension_duration_minutes`
- `delete_when_empty_minutes`
- `category_id`
- `updated_at`

初回実装では `purchase_mode = create_payment` のみをコマンドから利用する。

`rental_voice_credits`

時間先買い方式の将来拡張用に、未使用時間を保存できる構造を残す。初回コマンド導線では利用しない。

- `id`
- `guild_id`
- `user_id`
- `remaining_minutes`
- `transaction_id`
- `created_at`
- `updated_at`

`rental_voice_channels`

作成済みレンタルVCを保存する。

- `id`
- `guild_id`
- `owner_user_id`
- `channel_id`
- `name`
- `purchase_mode`
- `started_at`
- `expires_at`
- `last_empty_at`
- `status`
- `created_transaction_id`
- `created_at`
- `updated_at`

`rental_voice_events`

VC作成、延長、削除、切断などのイベントを保存する。

- `id`
- `guild_id`
- `rental_voice_channel_id`
- `type`
- `actor_user_id`
- `target_user_id`
- `details_json`
- `created_at`

`admin_audit_logs`

管理者操作の監査ログを保存する。

- `id`
- `guild_id`
- `actor_user_id`
- `action`
- `target_user_id`
- `reason`
- `before_json`
- `after_json`
- `details_json`
- `discord_channel_id`
- `discord_message_id`
- `created_at`

管理者操作でDiscordログチャンネルへの送信を試みた場合は、送信できたチャンネルIDとメッセージIDを監査ログへ関連付ける。ログ未設定や送信失敗でも本体操作は成功扱いとし、失敗概要は `details_json` に残す。

`schema_migrations`

DBスキーマ変更の適用履歴を保存する。

- `version`
- `name`
- `applied_at`

管理者による残高変更では、操作者、対象者、変更前後、理由を必ず保存する。

## 状態遷移

### VC浮上ボーナス

```text
not_in_voice -> active_session -> ended_session -> reward_calculated -> transaction_created
```

再起動やDiscordイベント取りこぼしがあるため、`active_session` は定期的にDBへ保存する。セッション終了後、JST基準の日次上限を確認し、付与できる場合のみ `transactions` と `voice_reward_grants` を作成する。

報酬対象外条件に該当した期間は eligible time に含めない。凍結中の期間は報酬対象外とし、解除後の遡及付与はしない。

### レンタルVC

```text
requested -> payment_created -> channel_created -> active -> expired -> deleted
requested -> payment_failed
payment_created -> channel_create_failed -> refund_created
active -> extended -> active
active -> owner_deleted -> deleted
active -> admin_deleted -> deleted
active -> empty_waiting -> deleted
```

作成時支払い方式では、チャンネル作成に失敗した場合は返金取引を作成する。時間先買い方式は初回コマンド導線では扱わない。

## Discord権限

必要なOAuth2スコープ:

- `bot`
- `applications.commands`

必要なGateway Intent:

- `Guilds`
- `GuildMembers`
- `GuildVoiceStates`

必要なBot権限:

- チャンネルを表示
- メッセージを送る
- 埋め込みリンク
- メッセージ履歴を読む
- チャンネルの管理
- 接続
- 発言
- メンバーを移動

`ロールの管理` は、初回実装でロールを操作しないため必須にしない。将来レンタルVC所有者ロールや凍結ロールを扱う場合に追加検討する。

レンタルVCカテゴリでは、BotがVCを作成、削除、権限変更できるようにする。メンバー切断や移動を行う場合は、Botロールの順位とDiscord権限を事前確認する。

## 設定

`.env` 必須:

- `DISCORD_TOKEN`
- `CLIENT_ID`
- `GUILD_ID`
- `DATABASE_PATH`

`.env` 任意初期値:

- `APP_NAME`
- `BOT_DISPLAY_NAME`
- `ADMIN_ROLE_IDS`
- `ADMIN_ALLOW_ALL`
- `LOG_CHANNEL_ID`

`ADMIN_ALLOW_ALL=true` は開発、テスト、ローカル初期確認の抜け道としてだけ使う。`NODE_ENV=production` では起動時に警告を出したうえで無効化し、本番の管理者経路はDiscord管理者権限またはDB設定の管理者ロールだけにする。

DB設定:

- `guild_settings.app_name`
- `guild_settings.bot_display_name`
- `guild_settings.currency_name`
- `guild_settings.log_channel_id`
- `guild_settings.admin_role_ids_json`
- `voice_reward_settings.interval_minutes`
- `voice_reward_settings.reward_amount`
- `voice_reward_settings.cap_amount`
- `voice_reward_settings.cap_window`
- `voice_reward_settings.eligible_channel_ids_json`
- `voice_reward_settings.excluded_channel_ids_json`
- `voice_reward_settings.eligible_role_ids_json`
- `voice_reward_settings.excluded_role_ids_json`
- `rental_voice_settings.purchase_mode`
- `rental_voice_settings.price_amount`
- `rental_voice_settings.duration_minutes`
- `rental_voice_settings.extension_price_amount`
- `rental_voice_settings.extension_duration_minutes`
- `rental_voice_settings.delete_when_empty_minutes`
- `rental_voice_settings.category_id`

運用値はDB設定を優先し、`.env` は初回起動と単一ギルド運用の補助として扱う。

## 既存DB移行

起動時マイグレーションでは、既存DBの初期スキーマをbaseline扱いし、追加制約やインデックスを段階的に適用する。

残高や履歴の意味を変える移行が必要になった場合は、別タスクとして次を行う。

- 現物DBのテーブル、カラム、制約、件数を確認する。
- 移行前にバックアップを作成する。
- dry-run で移行結果の件数、総残高、差分を確認する。
- 既存残高は `transactions.type = migration_import` として記録する。
- 通貨名は移行時点の `currency_name_snapshot` に保存する。
- 移行元のテーブル名、カラム名、件数、合計残高を移行ログに残す。
- 移行後に wallets、bank_accounts、transactions の整合性を検証する。

既存DBを直接書き換えてはならない。

## 運用上の注意

- 経済DBはWAL込みで定期バックアップする。
- 通貨残高は監査対象なので、手動SQLで直接更新しない。
- Botトークン、Discordの本番認証情報、実DB、個人情報を不用意に読み書き、表示、コミットしない。
- Bot権限はレンタルVCカテゴリに限定する。
- 管理者操作チャンネルは `@everyone` から見えないようにする。
- 通貨名を変更しても、過去履歴には当時の表示名を `currency_name_snapshot` として残す。
- 大きな残高変更や移行後は、総残高と取引履歴の整合性を確認する。
- 本番Bot起動、本番Discord権限変更、既存DB移行は、明示依頼があるまで行わない。
- Discordコマンド定義を追加、削除、変更した場合は、ビルド後に `pnpm deploy-commands` を実行して対象ギルドへ再登録する。
- `/admin-maintenance run` は定期処理の手動補助と運用復旧用であり、開発者用テストコマンドとして扱わない。

## 受け入れ条件

### 財布、銀行

- 残高確認、預入、引出、送金、管理者付与、減算、上書きが成功する。
- 残高不足、凍結中、負数入力、0入力、自己送金が拒否される。
- 全残高変更に `transactions` が残る。
- 残高は負数にならない。

### 管理者、監査

- 管理者操作には理由入力が必要。
- 操作者、対象者、変更前後、理由が `admin_audit_logs` に残る。
- 一般ユーザーは自分以外の履歴を見られない。
- 権限不足時は日本語で理由を返す。

### VC報酬

- 条件を満たすVC滞在に30分ごと150ゴールドが付与される。
- JST 0:00区切りの日次600ゴールド上限を超えない。
- 1人VC、AFK、ミュート、スピーカーミュート、凍結中、除外VC、除外ロールは付与されない。
- Bot再起動後もDB上の active session から破綻なく再開できる。

### レンタルVC

- 作成時支払いでVCが作成され、期限が設定される。
- 延長時に追加支払いと期限延長が記録される。
- 期限切れ、所有者削除、管理者削除、無人削除が記録される。
- チャンネル作成失敗時は返金取引が作られる。

### Discord UI

- 個人情報系返信は ephemeral。
- 管理者操作結果は ephemeral。
- ログチャンネル未設定時もコマンド自体は失敗せず、DB監査ログは残る。
- 送金やVC作成の公開ログは設定されたログチャンネルへ送られる。

## 初期実装順序

1. 設定読み込みとSQLite初期化
2. DBスキーマ、マイグレーション、リポジトリ層
3. 財布、銀行、取引履歴
4. 管理者の残高操作と監査ログ
5. 凍結
6. ユーザー向けDiscordコマンド
7. VC浮上ボーナス
8. レンタルVC作成、延長、削除
9. 管理者設定コマンド
10. Vitestによる受け入れ条件の自動テスト
