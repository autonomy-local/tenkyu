# 画面レビューと視覚リグレッションテスト

画面に関わるファイル（`src/ui/`、`admin-ui/`、`e2e/` 等）を変更する PR では、GitHub Actions の `UI Screenshots` ワークフローが自動で画面を撮影し、基準画像との差分を PR のコメントに投稿します（[ADR 0011](decisions/0011-画面レビューと視覚リグレッションテスト.md)）。

## 仕組み

1. **実行環境**: CI の中で `wrangler dev`（Miniflare、ローカル D1 ＋ `MAILER=memory`）を立て、Nix（`flake.lock`）で固定した Playwright（Chromium）で撮影します
2. **撮影の幅**: スマートフォンの幅 **390px**（`390x844`、フルページ）
3. **入力の値**: テスト用の固定値（`test@example.com` など）のみを使います。リポジトリは公開のため、実在のメールアドレスや秘密情報は使いません
4. **画像の置き場所**: `ui-screenshots` ブランチの `pr-<PR番号>/` に自動でコミットし、`raw.githubusercontent.com` の URL で PR コメントに埋め込みます。PR を閉じると自動で削除されます
5. **差分の判定**: `e2e/baselines/` の基準画像と比較し、差分があれば差分画像を生成して PR コメントに示します。**視覚差分があっても CI は落としません**（レビューアーが画像を見て判断します）

手動でスクリーンショット用のブランチを作ったり、手で画像を貼ったりする必要はありません。

## 対象の画面

| ファイル名 | 画面と状態 |
| --- | --- |
| `auth-login.png` | `GET /auth/login`（通常） |
| `auth-login-error.png` | `GET /auth/login`（メールアドレス形式エラー） |
| `auth-code.png` | `GET /auth/code`（通常） |
| `auth-code-error.png` | `GET /auth/code`（確認コード不一致エラー） |

## 手元で撮影・差分を確認する

```sh
nix develop .#ts --command pnpm run build
nix develop .#ts --command pnpm run e2e:screenshots
```

撮影結果と差分画像は `e2e/output/`（`.gitignore` 済み）に出力されます。

## 基準画像を更新する手順

画面の見た目を意図的に変えた場合は、基準画像（`e2e/baselines/*.png`）を更新して同じ PR に含めます。環境差による揺れを防ぐため、必ず Nix の開発シェル内で実行します。

1. 画面の変更を実装し、`src/ui/styles/` を変えた場合はスタイルを書き出す
   ```sh
   nix develop .#ts --command pnpm run build:ui
   ```
2. 管理画面をビルドし、基準画像を撮り直す
   ```sh
   nix develop .#ts --command pnpm run build
   nix develop .#ts --command pnpm run e2e:update-baselines
   ```
3. `e2e/baselines/` に更新された画像を確認し、PR のコミットに含める
   ```sh
   git status e2e/baselines/
   ```
