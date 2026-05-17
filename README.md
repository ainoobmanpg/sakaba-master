# 酒場のマスター

Discordサーバー内の経済、銀行、送金、VC報酬、レンタルVCを扱うBotです。

最優先事項は監査性です。通貨残高に影響する操作は `transactions` に、管理者操作は `admin_audit_logs` に記録します。取消、返金、補填は既存履歴を削除せず、新しい逆向きの履歴として残します。

非技術者の運用者は、まず [運用者ガイド](docs/OPERATOR_GUIDE.md) を読んでください。Discord上で日常確認すること、触ってよい操作、止めて技術者へ相談する場面をまとめています。

## ドキュメント

運用者向け:

- [運用者ガイド](docs/OPERATOR_GUIDE.md): Discord上の日常運用、初期確認、困った時の相談材料です。
- [コマンドリファレンス](docs/COMMANDS.md): ユーザー向け、管理者向けスラッシュコマンドの一覧です。

技術者向け:

- [設計仕様](docs/DESIGN.md): 仕様と設計方針の正本です。仕様判断に迷ったらここを優先します。
- [運用手順](docs/OPERATIONS.md): 環境変数、Discord権限、チャンネル準備、デプロイ、復旧確認のRUNBOOKです。
- [内部設計メモ](docs/ARCHITECTURE.md): ソース構成、DB、サービス層の責務、重要な不変条件です。
- [自動テストと自動確認](docs/AUTOMATED_TESTING.md): 手動確認を減らすための自動チェック手順です。

移行・セキュリティ向け:

- [稼働譲渡・DB移行手順](docs/HANDOFF.md): 引き渡し、ホスト移行、DBスナップショット、二重起動防止、切り戻しの手順です。
- [セキュリティ注意事項](docs/SECURITY.md): 公開してはいけないもの、スクリーンショット注意、漏洩時の一次対応です。

現在の確認・調整は開発鯖運用を前提にしています。`ADMIN_ALLOW_ALL=true` は開発・テスト用の抜け道で、`NODE_ENV=production` では無効化されます。本番運用前には `ADMIN_ALLOW_ALL=false` とし、Discord上で実管理者ロール、ログチャンネル、レンタルVCカテゴリを設定してください。

## 技術スタック

- Node.js 20
- TypeScript
- discord.js v14
- better-sqlite3
- pnpm
- Vitest

## ローカル開発

非技術者向けの入口として、対話式セットアップCLIを用意しています。Node.js 20以上と pnpm が使える状態で、次を実行します。

```bash
pnpm run setup
```

CLIは `.env` の作成と不足確認、`pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm build`、`pnpm smoke-test` までを行います。`--check-only` はファイルを更新せず、`--no-input` は対話入力を使わずに確認します。本番前の読み取り専用確認だけをしたい場合は次を使います。

```bash
pnpm run setup -- --mode production-check
```

`production-check` は `ADMIN_ALLOW_ALL=true`、管理者ロール未設定、ログチャンネル未設定、ローカルDB向けに見える `DATABASE_PATH` を注意として表示します。`pnpm deploy-commands`、Bot起動、`pnpm smoke-test:live`、systemd操作、本番env編集、本番DB操作、Discord権限変更は自動実行しません。

技術者が手で確認する場合:

```bash
pnpm install --frozen-lockfile
cp .env.example .env
pnpm typecheck
pnpm test
pnpm build
```

`.env` には Bot トークンやギルドIDを入れます。トークンや本番DBをリポジトリに置かないでください。

Botを起動する場合:

```bash
pnpm build
pnpm start
```

スラッシュコマンド登録は、登録先ギルドと環境変数を確認してから実行します。

```bash
pnpm build
pnpm deploy-commands
```

## テスト

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm smoke-test
```

`pnpm smoke-test` はDiscordへ接続せず、主な操作の流れをローカルで確認します。結果は「成功/失敗/注意/未実施」で表示され、必要に応じてHTMLレポートも作れます。

稼働譲渡やDB復元の前後では、読み取り専用のDBスナップショットを残します。

```bash
pnpm handoff-check -- --database /path/to/sakaba-master.sqlite --json reports/handoff-before.json
```

テストには Discord コマンド定義の形状検証が含まれます。必須項目が任意項目より後ろに来ると Discord API 登録で失敗するため、`tests/discord-commands.test.ts` で検知します。

## 本番運用

本番の固定パス、systemd、DB、コマンド登録、サービス再起動は [運用手順](docs/OPERATIONS.md) に従います。ホスト移行や運用担当の引き継ぎは [稼働譲渡・DB移行手順](docs/HANDOFF.md) を確認します。

本番Discordサーバーへの操作、Bot起動、権限変更、DB移行は明示的な依頼がある場合だけ行います。DBを直接書き換える場合は、先にバックアップと構造確認を行います。
