# 酒場のマスター 初期設計

酒場のマスターは、Discordサーバー内の経済管理とレンタルVC施設管理を扱うBotです。

この文書は初期設計のたたき台です。まだコード実装、DBマイグレーション、Discordコマンド定義は行いません。BOT表示名、通貨名、価格、報酬額は後から変更できる前提で設計します。

## 前提

- リポジトリ名は `sakaba-master` とする。
- BOT表示名は仮名として扱い、実装時は `APP_NAME` と `BOT_DISPLAY_NAME` で管理する。
- 初期通貨表示名は `ゴールド` とするが、実装時は設定で変更できるようにする。
- 村人Aとは別BOT、別DB、別Discord権限で運用する。
- 既存DBは必須移行ではなく、移行も可能な候補として扱う。
- 将来実装時の第一候補スタックは Node.js 20、TypeScript、discord.js、SQLite とする。

## 目的

酒場のマスターは、サーバー内の経済活動をDiscord上で扱いやすくし、VC利用に連動した報酬やレンタルVCの購入、作成、削除を管理します。

管理者から見ると、次の導線を提供します。

- メンバーの財布と銀行残高を確認する
- 残高の付与、没収、凍結を行う
- 送金や残高変更の履歴を追う
- VC浮上ボーナスの条件と金額を設定する
- レンタルVCの価格、期限、削除条件を設定する
- 問題発生時に監査ログから操作履歴を確認する

## 村人Aとの分離理由

村人Aは応募プロフィール、面接記録、合否操作を扱うBotです。酒場のマスターは通貨残高、送金、VC報酬、VC作成など、継続的な経済状態を扱います。

この2つを分ける理由は次の通りです。

- 保存する個人情報と経済ログの性質が異なる。
- 必要なDiscord権限が異なる。
- 障害時の影響範囲を分けられる。
- 経済操作は監査と復旧が重要で、応募管理とは運用者が異なる可能性がある。
- 将来どちらか一方だけを停止、再起動、移行しやすい。

## 機能一覧

### 財布

メンバーごとの即時利用可能残高を管理します。

- 残高確認
- 管理者による付与、減算、上書き
- ユーザー間送金
- 残高不足チェック
- 凍結中の利用制限
- すべての増減を取引履歴へ記録

### 銀行

財布とは別に、預金用の銀行残高を管理します。

- 預け入れ
- 引き出し
- 管理者による調整
- 銀行口座単位の凍結
- 財布と銀行間の移動履歴

利息、手数料、引き出し制限は未確定です。初期実装では必須機能にしない方針です。

### 送金

メンバー同士で `ゴールド` を送れるようにします。

- 送金元、送金先、金額、理由を保存する
- 送金元の残高不足を拒否する
- 凍結中の送金を拒否する
- Botや管理者による代理送金を区別して記録する
- 取消や補填は新しい逆向き取引として記録し、元履歴は消さない

### 履歴

通貨残高に影響する操作は必ず `transactions` に記録します。

- 送金
- 管理者付与
- 管理者減算
- 財布と銀行の移動
- VC浮上ボーナス
- VC購入
- 返金
- 移行インポート
- 凍結に伴う調整

履歴は、一般ユーザー向けと管理者向けで閲覧範囲を分けます。一般ユーザーは自分に関係する履歴のみ、管理者は対象ユーザーや期間で検索できる想定です。

### 凍結

不正利用、調査、運用上の理由でアカウントを凍結できます。

- 財布のみ凍結
- 銀行のみ凍結
- 経済機能全体の凍結
- 凍結理由、実行者、開始日時、解除日時を保存する
- 凍結中でも管理者による履歴閲覧と残高確認は可能にする

凍結中にVC浮上ボーナスを付与するかは未確定です。初期案では、凍結中は新規付与を停止し、解除後の遡及付与はしません。

### VC浮上ボーナス

メンバーがVCに参加している時間に応じて通貨を付与します。

初期案:

- 30分ごとに150ゴールド
- 1日の上限は600ゴールド
- 管理者パネルで間隔、金額、上限、対象VC、除外VCを変更可能にする

実装時は `GuildVoiceStates` イベントで入退室を検知し、セッション単位で集計します。途中でBotが再起動した場合でも、DBに保存したセッションから再開できる設計にします。

検討事項:

- 上限を日次、週次、セッション単位のどれにするか
- ミュート、スピーカーミュート、AFKチャンネル滞在を対象外にするか
- 少人数や1人VCを対象にするか
- 報酬対象ロール、除外ロールを使うか

### VC作成と購入

レンタルVCを通貨で購入できるようにします。購入方式は2種類を想定します。

1. 先に時間を購入する方式
   - ユーザーが利用時間を購入する。
   - 購入済み時間を使ってVCを作成する。
   - 未使用時間の残高管理が必要になる。

2. 作成時に支払う方式
   - ユーザーがVC作成時に金額を支払う。
   - 作成されたVCに期限を設定する。
   - 延長時は追加支払いを行う。

初期設計では両方に対応できるDB構造にします。ただし、最初の実装ではどちらか一方に絞ってもよいように、設定で有効方式を切り替えます。

### VC自動削除

レンタルVCは条件に応じて自動削除します。

- 期限切れ
- 所有者による削除
- 管理者による削除
- 一定時間無人
- 残高不足による延長失敗

削除前に通知するか、削除後にログだけ残すかは設定可能にします。

### VC切断

レンタルVCの管理機能として、必要に応じてメンバーを切断または移動できるようにします。

- VC所有者が自分のレンタルVCから対象メンバーを切断する
- 管理者が任意のレンタルVCから対象メンバーを切断する
- 切断操作は監査ログに残す

所有者にどこまで権限を渡すかは未確定です。初期案では、所有者の切断権限は設定で有効化するまで無効にします。

### ログ

次のログを保存します。

- 通貨取引ログ
- 管理者操作ログ
- VC作成、延長、削除ログ
- VC浮上ボーナス付与ログ
- エラー、権限不足、Discord API失敗ログ

Discordのログ出力先チャンネルは管理者パネルで設定できるようにします。

## Discordコマンド案

最終的なコマンド名は実装時に調整します。

ユーザー向け:

- `/balance` 残高確認
- `/bank` 銀行残高と預け入れ、引き出し
- `/pay` 送金
- `/history` 自分の履歴確認
- `/vc-rent` レンタルVC購入または作成
- `/vc-extend` レンタルVC延長
- `/vc-delete` 自分のレンタルVC削除

管理者向け:

- `/admin-balance` 残高確認、付与、減算、上書き
- `/admin-freeze` 凍結、解除
- `/admin-history` 履歴検索
- `/admin-vc` VC設定、削除、延長、所有者変更
- `/admin-reward` VC浮上ボーナス設定
- `/admin-config` 通貨名、価格、ログチャンネルなどの設定

管理者操作はロール判定に加えて、必要ならDiscord権限も確認します。

## DB方針

SQLiteを第一候補とします。経済ログは後から追跡できることを優先し、残高だけを更新して履歴を残さない実装は禁止します。

### 候補テーブル

`guild_settings`

サーバー単位の設定を保存します。

- `guild_id`
- `app_name`
- `bot_display_name`
- `currency_name`
- `log_channel_id`
- `admin_role_ids`
- `created_at`
- `updated_at`

`wallets`

メンバーの財布残高を保存します。

- `guild_id`
- `user_id`
- `balance`
- `is_frozen`
- `freeze_reason`
- `created_at`
- `updated_at`

`bank_accounts`

メンバーの銀行残高を保存します。

- `guild_id`
- `user_id`
- `balance`
- `is_frozen`
- `freeze_reason`
- `created_at`
- `updated_at`

`transactions`

通貨残高の増減履歴を保存します。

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

凍結履歴を保存します。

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

VC浮上ボーナス設定を保存します。

- `guild_id`
- `interval_minutes`
- `reward_amount`
- `cap_amount`
- `cap_window`
- `eligible_channel_ids`
- `excluded_channel_ids`
- `eligible_role_ids`
- `excluded_role_ids`
- `updated_at`

`voice_reward_sessions`

VC滞在セッションを保存します。

- `id`
- `guild_id`
- `user_id`
- `voice_channel_id`
- `joined_at`
- `left_at`
- `eligible_seconds`
- `rewarded_amount`
- `status`
- `created_at`
- `updated_at`

`voice_reward_grants`

実際に付与したVC報酬を保存します。

- `id`
- `guild_id`
- `user_id`
- `session_id`
- `transaction_id`
- `amount`
- `window_key`
- `granted_at`

`rental_voice_settings`

レンタルVCの価格と期限設定を保存します。

- `guild_id`
- `purchase_mode`
- `price_amount`
- `duration_minutes`
- `extension_price_amount`
- `extension_duration_minutes`
- `delete_when_empty_minutes`
- `category_id`
- `updated_at`

`rental_voice_credits`

先に時間購入する方式で、未使用時間を保存します。

- `id`
- `guild_id`
- `user_id`
- `remaining_minutes`
- `transaction_id`
- `created_at`
- `updated_at`

`rental_voice_channels`

作成済みレンタルVCを保存します。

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

VC作成、延長、削除、切断などのイベントを保存します。

- `id`
- `guild_id`
- `rental_voice_channel_id`
- `type`
- `actor_user_id`
- `target_user_id`
- `details_json`
- `created_at`

`admin_audit_logs`

管理者操作の監査ログを保存します。

- `id`
- `guild_id`
- `actor_user_id`
- `action`
- `target_user_id`
- `details_json`
- `discord_channel_id`
- `discord_message_id`
- `created_at`

### 既存DB移行候補

依頼時の画像では、既存DBに `wallet` と `wallet_bank` らしき構造がある可能性がある。

移行は必須ではありません。必要になった場合だけ、現物DBを確認して移行スクリプトを作成します。

移行時の方針:

- 既存DBを直接書き換えない。
- 先にバックアップを取る。
- 既存残高は `transactions.type = migration_import` として記録する。
- 通貨名は移行時点の `currency_name_snapshot` に保存する。
- 移行元のテーブル名、カラム名、件数、合計残高を移行ログに残す。

## 状態遷移

### VC浮上ボーナス

```text
not_in_voice -> active_session -> ended_session -> reward_calculated -> transaction_created
```

再起動やDiscordイベント取りこぼしがあるため、`active_session` は定期的にDBへ保存します。セッション終了後、報酬上限を確認し、付与できる場合のみ `transactions` と `voice_reward_grants` を作成します。

### レンタルVC

```text
requested -> payment_reserved -> channel_created -> active -> expired -> deleted
requested -> payment_failed
active -> extended -> active
active -> owner_deleted -> deleted
active -> admin_deleted -> deleted
active -> empty_waiting -> deleted
```

支払いとDiscordチャンネル作成の途中で失敗する可能性があります。作成時支払い方式では、チャンネル作成に失敗した場合は返金取引を作成します。先に時間購入する方式では、VC作成に失敗した場合は購入済み時間を消費しません。

## Discord権限

必要になる可能性がある権限とIntentは次の通りです。

OAuth2スコープ:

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
- メンバーを移動
- ロールの管理

`ロールの管理` は、将来レンタルVC所有者ロールや凍結ロールを扱う場合に必要になる可能性があります。初期実装でロールを操作しないなら必須から外せます。

レンタルVCカテゴリでは、BotがVCを作成、削除、権限変更できるようにします。メンバー切断や移動を行う場合は、Botロールの順位とDiscord権限を事前確認する必要があります。

## 管理者パネル

管理者パネルは、Discordのスラッシュコマンドとボタン、モーダルを中心に実装する想定です。Web管理画面は初期範囲外です。

管理対象:

- `APP_NAME`
- `BOT_DISPLAY_NAME`
- 通貨表示名
- VC浮上ボーナスの間隔、金額、上限、上限単位
- VC報酬対象チャンネル、除外チャンネル
- VC報酬対象ロール、除外ロール
- レンタルVC価格
- レンタルVC期限
- レンタルVC延長価格
- レンタルVC自動削除条件
- ログ出力先チャンネル
- 管理者ロール
- ユーザー残高
- ユーザー凍結状態
- 取引履歴検索

管理者が残高を変更する場合は、必ず理由入力を求めます。理由、操作した管理者、変更前後の残高、関連Discordメッセージは監査ログに残します。

## 設定項目案

`.env` で最低限の起動設定を読み、サーバーごとの運用値はDBに保存します。

`.env` 候補:

- `APP_NAME`
- `BOT_DISPLAY_NAME`
- `DISCORD_TOKEN`
- `CLIENT_ID`
- `GUILD_ID`
- `DATABASE_PATH`
- `ADMIN_ROLE_IDS`
- `LOG_CHANNEL_ID`

DB設定候補:

- `currency_name`
- `voice_reward_interval_minutes`
- `voice_reward_amount`
- `voice_reward_cap_amount`
- `voice_reward_cap_window`
- `rental_voice_purchase_mode`
- `rental_voice_price_amount`
- `rental_voice_duration_minutes`
- `rental_voice_extension_price_amount`
- `rental_voice_extension_duration_minutes`
- `rental_voice_delete_when_empty_minutes`

## 運用上の注意

- 経済DBはWAL込みで定期バックアップする。
- 通貨残高は監査対象なので、手動SQLで直接更新しない。
- BotトークンはGitHubへ公開しない。
- Bot権限はレンタルVCカテゴリに限定する。
- 管理者操作チャンネルは `@everyone` から見えないようにする。
- 通貨名を変更しても、過去履歴には当時の表示名を `currency_name_snapshot` として残す。
- 大きな残高変更や移行後は、総残高と取引履歴の整合性を確認する。

## 未確定事項

- 前任者DBの現物構造
- 既存通貨名との互換
- `wallet` と `wallet_bank` らしきテーブルの正確な意味
- 銀行の利息、手数料、引き出し制限
- 凍結時にVC浮上ボーナスを止めるか
- 凍結時に銀行引き出しだけ許可するか
- 一般ユーザーが見られる履歴の範囲
- 管理者によるロール単位送金を許可するか
- レンタルVC所有者に切断権限を渡すか
- VC削除前通知のタイミング
- 無人削除条件を期限より優先するか
- 1人VCやAFK状態をVC浮上ボーナス対象にするか
- VC購入方式を初期実装で両対応するか、どちらか一方に絞るか

## 要件レビュー観点

設計レビューでは次を確認します。

- 村人Aと責務が混ざっていないこと。
- 通貨残高の変更が必ず `transactions` に残ること。
- 管理者操作が `admin_audit_logs` に残ること。
- VC報酬、VC購入、VC削除の状態遷移が追えること。
- BOT名、通貨名、価格、ボーナス額が後から変更可能であること。
- 既存DBを移行しない選択肢も残っていること。
- Discord権限が必要最小限に分けられること。

## 初期実装候補の順序

1. 設定読み込みとSQLite初期化
2. 財布、銀行、取引履歴
3. 管理者の残高操作と履歴確認
4. 凍結
5. VC浮上ボーナス
6. レンタルVC作成、延長、削除
7. 既存DB移行スクリプト

この順序なら、経済ログの中核を先に固めたうえで、VC報酬と施設管理を追加できます。
