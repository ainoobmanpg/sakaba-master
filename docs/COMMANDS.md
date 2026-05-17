# コマンドリファレンス

この文書は Discord 上で使うスラッシュコマンドの運用リファレンスです。仕様判断の正本は [DESIGN.md](DESIGN.md) です。

## 共通ルール

- コマンド名は英語、表示文言は日本語です。
- 個人残高、履歴、管理者操作結果は、本人または管理者だけに見える返信（ephemeral）で返します。
- 管理者コマンドは、DB設定の管理者ロール、Discordの管理者権限、または開発・テスト用の一時管理モード（`ADMIN_ALLOW_ALL=true`）で許可されます。`NODE_ENV=production` では一時管理モードは無効化されます。
- 管理者が状態を変更する操作には `reason` が必須です。
- 通貨残高に影響する操作は、取引履歴（`transactions`）に記録します。
- 管理者操作は、管理者操作ログ（`admin_audit_logs`）に記録します。
- 履歴や調査用の表示では、例として `送金（transfer）` のように日本語名と内部コードを併記します。取引履歴には方向、財布差分、銀行差分、送金元、送金先、実行元も表示します。

## ユーザー向け

| コマンド | 引数 | 内容 |
| --- | --- | --- |
| `/balance` | なし | 自分の財布残高と銀行残高を確認します。 |
| `/bank balance` | なし | 自分の銀行残高を確認します。 |
| `/bank deposit` | `amount` | 財布から銀行へ預け入れます。 |
| `/bank withdraw` | `amount` | 銀行から財布へ引き出します。 |
| `/pay` | `user`, `amount`, `reason?` | メンバーへ送金します。自己送金、0以下、残高不足、凍結中は拒否します。送金成功時は受取人へDM通知を試みますが、DM失敗では送金を取り消しません。 |
| `/history` | なし | 自分に関係する最新の取引履歴を確認します。 |
| `/vc-rent` | `name` | レンタルVCを作成します。作成価格を財布から支払い、Discordチャンネル作成に失敗した場合は返金します。 |
| `/vc-extend` | `id` | 自分のレンタルVCを延長します。延長価格を財布から支払います。 |
| `/vc-delete` | `id` | 自分のレンタルVCを削除扱いにします。 |

## 管理者向け

| コマンド | 引数 | 内容 |
| --- | --- | --- |
| `/admin-balance grant` | `user`, `account`, `amount`, `reason` | 財布または銀行へ残高を付与します。 |
| `/admin-balance deduct` | `user`, `account`, `amount`, `reason` | 財布または銀行から残高を減算します。負数残高になる操作は拒否します。 |
| `/admin-balance set` | `user`, `account`, `amount`, `reason` | 財布または銀行残高を指定値へ上書きします。 |
| `/admin-freeze freeze` | `user`, `target`, `reason` | 財布、銀行、または全体を凍結します。 |
| `/admin-freeze unfreeze` | `user`, `target`, `reason` | 財布、銀行、または全体の凍結を解除します。 |
| `/admin-freeze status` | `user` | 財布と銀行の凍結状態、凍結理由を確認します。 |
| `/admin-history transactions` | `user`, `limit?` | 対象ユーザーに関係する取引履歴を確認します。 |
| `/admin-history audit` | `user?`, `limit?` | 管理者操作ログを確認します。`user` 指定時は操作者または対象者で絞り込みます。 |
| `/admin-vc list` | なし | レンタルVC一覧を確認します。`利用中（active）` など、日本語名と内部コードを併記します。 |
| `/admin-vc show` | `id` | レンタルVCの所有者、Discordチャンネル、期限、状態、無人になった時刻を確認します。 |
| `/admin-vc delete` | `id`, `reason` | レンタルVCを管理者削除として記録し、Discordチャンネル削除を試みます。 |
| `/admin-vc extend` | `id`, `reason` | レンタルVCを管理者権限で無償延長します。所有者の財布残高は減らしません。 |
| `/admin-vc owner` | `id`, `user`, `reason` | レンタルVCの所有者を変更します。 |
| `/admin-vc settings` | `reason`, `price?`, `duration?`, `extend-price?`, `extend-duration?`, `empty-delete?`, `category?` | レンタルVCの価格、期限、無人削除、作成カテゴリを更新します。変更項目が0件の場合は拒否します。`category` はカテゴリチャンネルだけ指定できます。 |
| `/admin-vc settings-show` | なし | レンタルVC設定を確認します。設定済みカテゴリを取得できない場合は、削除済みまたは権限不足の可能性を表示します。 |
| `/admin-vc settings-clear` | `field`, `reason` | レンタルVC設定の一部を解除します。現在は `field:category` で作成カテゴリを未設定へ戻せます。 |
| `/admin-reward show` | なし | VC報酬設定を確認します。 |
| `/admin-reward set` | `reason`, `interval?`, `amount?`, `daily-cap?`, `eligible-vc1?`..`eligible-vc3?`, `excluded-vc1?`..`excluded-vc3?`, `eligible-role1?`..`eligible-role3?`, `excluded-role1?`..`excluded-role3?` | VC報酬の間隔、報酬額、日次上限、対象/除外VC、対象/除外ロールを更新します。変更項目が0件の場合は拒否します。日次上限はJST 0:00区切りです。 |
| `/admin-reward clear` | `field`, `reason` | VC報酬の対象/除外設定を空に戻します。`field` は `eligible-vcs`、`excluded-vcs`、`eligible-roles`、`excluded-roles` です。 |
| `/admin-maintenance run` | `reason` | 期限切れ/無人レンタルVC削除とVC報酬チェックを手動実行します。 |
| `/admin-config show` | なし | 通貨名、ログチャンネル、管理者ロール、一時管理モードを確認します。 |
| `/admin-config currency` | `name`, `reason` | 通貨名を更新します。過去の取引履歴に保存済みの通貨名（`currency_name_snapshot`）は変わりません。 |
| `/admin-config log-channel` | `channel`, `reason` | 公開ログ送信先チャンネルを更新します。送信可能なテキストチャンネルだけ指定できます。 |
| `/admin-config admin-roles` | `role1`, `reason`, `role2?`, `role3?`, `role4?`, `role5?` | Discord UIで選択したロールを管理者ロールとして上書きします。 |
| `/admin-config admin-roles-clear` | `reason` | 管理者ロール設定を空に戻します。一時管理モードやDiscord管理者権限がない状態で実行するとロックアウトするため、理由付きの明示操作にしています。 |

## 運用確認の流れ

初期設定後は次の順で確認します。

1. `/admin-config show` で通貨名、ログチャンネル、管理者ロール、一時管理モードを確認する。
2. `/admin-reward show` でVC報酬設定を確認する。
3. `/admin-vc settings category:<カテゴリ>` でレンタルVC作成カテゴリを設定する。
4. `/admin-balance grant` でテストユーザーに少額を付与する。
5. `/balance`、`/pay`、`/bank deposit`、`/bank withdraw` を確認する。
6. `/vc-rent`、`/vc-extend`、`/vc-delete` を確認する。
7. `/admin-history transactions` と `/admin-history audit` で履歴が残っていることを確認する。

## 注意事項

- `/admin-maintenance run` は定期処理の復旧補助です。報酬を人工的に発生させるテスト専用コマンドではありません。
- レンタルVC作成カテゴリでBotに `チャンネルの管理` がない場合、`/vc-rent` はDiscordチャンネル作成に失敗し、支払いは返金されます。
- レンタルVC所有者には、作成されたVCを利用するための閲覧、接続、発言などの権限だけを明示付与します。チャンネル管理、削除、名前変更、メンバー管理はBotコマンド経由で行います。
- `/admin-vc extend` は管理者による救済・運用調整用の無償延長です。所有者に課金する延長は、所有者本人が `/vc-extend` を実行します。
- ログチャンネルが未設定、または送信に失敗しても、DB上の監査ログを正としてコマンド自体は継続します。管理者操作では、Discordログ送信成功時のチャンネルID/メッセージID、または送信失敗概要を監査ログに残します。
