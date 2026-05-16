# AGENTS.md

このリポジトリは、Discord Bot「酒場のマスター」のためのプロジェクトです。

応答、作業メモ、レビューコメント、ドキュメント更新は原則として日本語で行ってください。コード識別子、Discordコマンド名、DBカラム名、エラーコードは既存の英語命名に合わせます。

## 一次情報

- 仕様と設計方針の正本は [docs/DESIGN.md](docs/DESIGN.md) です。
- 実装やドキュメントを変更する前に、関連する設計内容を `docs/DESIGN.md` で確認してください。
- この文書と `docs/DESIGN.md` に差分がある場合は、`docs/DESIGN.md` を優先してください。
- 仕様を変更した場合は、必要に応じて `docs/DESIGN.md` とこの文書を同期更新してください。
- 実装構成の確認には [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、コマンド仕様の確認には [docs/COMMANDS.md](docs/COMMANDS.md)、運用手順の確認には [docs/OPERATIONS.md](docs/OPERATIONS.md) を参照してください。

## プロジェクト方針

- 初回実装スタックは Node.js 20、TypeScript、discord.js v14、better-sqlite3、pnpm、Vitest です。
- 村人Aとは別Bot、別DB、別Discord権限で運用する前提を守ってください。
- BOT表示名、通貨名、価格、報酬額は後から変更できる前提で扱ってください。
- 単一ギルド運用を前提にしつつ、DBには `guild_id` を保持し、将来の複数ギルド運用を壊さないでください。
- コマンド名とサブコマンド名は英語、Discord上の表示文言とエラー文言は日本語にしてください。
- 個人残高、履歴、管理者操作結果など、個人情報や運用状態を含む返信は原則 ephemeral にしてください。
- `.env` は秘密情報と起動補助に限定し、運用値はDB設定を優先してください。

## ソース構成と責務

- `src/config.ts`: 環境変数読み込み。秘密情報や本番値をログ出力しないでください。
- `src/index.ts`: Discord client、DB、サービス、定期処理の起動を組み立てます。
- `src/deploy-commands.ts`: ギルド向けスラッシュコマンド登録です。本番登録は明示依頼がある場合だけ実行してください。
- `src/db/`: better-sqlite3 の初期化、スキーマ、マイグレーション、行型を扱います。
- `src/services/`: 経済、設定、VC報酬、レンタルVCのドメイン処理を置きます。残高や監査対象の状態変更はここを中心に実装してください。
- `src/discord/`: コマンド定義、ハンドラ、返信、権限判定、VoiceState、メンテナンス処理を扱います。Discord API失敗時もDB監査ログを正とする方針を守ってください。
- `src/shared/`: `DomainError`、JSON、時刻など横断ヘルパを置きます。
- `tests/`: Vitestの単体・統合寄りテストです。DBは原則インメモリで検証します。

## 実装ルール

- TypeScriptは既存のESM形式に合わせ、相対importには `.js` 拡張子を付けてください。
- 金額は整数で扱い、負数残高を発生させないでください。ユーザー入力金額は `assertPositiveAmount` など既存の検証方針に合わせます。
- ユーザーに返すドメインエラーは `DomainError` で日本語メッセージと安定した英語の `code` を持たせてください。
- 時刻はISO文字列を基本にし、VC報酬の日次上限はJST 0:00区切りの既存ヘルパに合わせてください。
- JSONをDBへ保存する場合は `src/shared/json.ts` のヘルパを使い、手書きの文字列連結でJSONを作らないでください。
- 管理者操作には理由を必須にし、変更前後や対象を監査ログへ残してください。
- Discordログチャンネルへの送信失敗や未設定は、DB操作まで失敗扱いにしない方針を守ってください。
- `ADMIN_ALLOW_ALL=true` は開発・確認用の一時設定として扱い、本番前提の案内や変更にしないでください。

## DB、監査、マイグレーション

- 通貨残高に影響する操作は、残高更新と `transactions` への記録を同一DBトランザクション内で行ってください。
- 管理者操作は、通貨残高に影響しない設定変更やVC管理も含めて `admin_audit_logs` に記録してください。
- 取消、返金、補填、移行補正は既存履歴を削除・上書きせず、新しい逆向き取引として記録してください。
- 通貨名変更後も過去履歴の表示が変わらないように、取引作成時点の `currency_name_snapshot` を保存してください。
- レンタルVCの状態履歴は物理削除せず、`rental_voice_channels.status` と `rental_voice_events` で表現してください。
- スキーマ変更は `src/db/schema.ts` と `src/db/migrations.ts` の両方を確認し、新規DBと既存DBの両方で破綻しないようにしてください。
- 既存DBを扱う作業では、直接書き換える前にバックアップ、構造確認、dry-run相当の検証を行ってください。

## 安全性と運用

- Botトークン、Discordの本番認証情報、実DB、個人情報を不用意に読み書き、表示、コミットしないでください。
- 本番Discordサーバーへの操作、Bot起動、権限変更、DB移行は、明示的な依頼や合意なしに行わないでください。
- 既存DBを扱う場合は直接書き換えず、先にバックアップと構造確認を行ってください。
- 経済ログは監査対象です。通貨残高の変更は必ず取引履歴に残す方針を壊さないでください。
- 取消や補填は元履歴を削除せず、新しい逆向き取引として記録する方針に従ってください。
- `pnpm deploy-commands`、`pnpm start`、systemd操作、本番DB操作は、本番Discordへ影響する可能性があるため明示依頼がある場合だけ実行してください。

## テストと確認

- 基本確認は `pnpm typecheck`、`pnpm test`、`pnpm build` です。
- 経済処理を変更したら `tests/economy.test.ts` を確認・更新してください。
- VC報酬処理を変更したら `tests/voice-reward.test.ts` を確認・更新してください。
- レンタルVC処理を変更したら `tests/rental-voice.test.ts` を確認・更新してください。
- 管理者権限や `ADMIN_ALLOW_ALL` を変更したら `tests/permissions.test.ts` を確認・更新してください。
- コマンド定義を変更したら `tests/discord-commands.test.ts` と `docs/COMMANDS.md` を確認し、required option が optional option より後ろに来ない検証を維持してください。
- DBスキーマやマイグレーションを変更したら `tests/database-migrations.test.ts` を確認・更新してください。
- 管理者コマンド入力検証を変更したら `tests/admin-commands.test.ts` を確認・更新してください。

## 将来の分割

`src/`, `docs/`, `scripts/` などのディレクトリが増え、領域ごとの詳細ルールが必要になった場合は、配下に追加の `AGENTS.md` を置いてルールを分割できます。深い階層の `AGENTS.md` は、その配下のファイルに対してこの文書より優先されます。
