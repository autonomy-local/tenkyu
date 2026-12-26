# セキュリティレビュー チェックリスト

本稼働の前にアカウント基盤の実装を確かめるためのセキュリティ観点のチェックリストです。
関連する設計・方針: [SECURITY.md](../SECURITY.md)、[ADR 0001](decisions/0001-セキュリティと扱うデータ.md)、[ADR 0002](decisions/0002-認証と認可.md)、[ADR 0004](decisions/0004-可観測性と運用の初手.md)、[ADR 0017](decisions/0017-Tenkyu（Account基盤）の初手.md)、[データベーススキーマ](schema.md)。

---

## 1. セッション

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| サーバー側でセッション状態を保持し、クライアントに渡すセッショントークンの平文を DB に保存せず暗号学的ハッシュで照合していること | `migrations/0002_sessions.sql`<br>`src/sessions/token.ts`<br>`src/sessions/store.ts`<br>`test/session-token.test.ts`<br>`test/session-store.test.ts` | ✓ 確認済み（`sessions.id` に `hashSessionId` による SHA-384 ハッシュ（#330 より前に作った行は SHA-256）のみを保存し、平文トークンを DB に保持しないことを `SessionStore.create` / `verify` および `test/session-token.test.ts`、`test/session-store.test.ts` で確認） | — |
| 主体（`sub`）およびサービスごとの同時アクティブセッション数の上限が正しく検証・強制されること | `src/sessions/store.ts`<br>`test/session-store.test.ts`<br>`test/session-store-ledger.test.ts` | ✓ 確認済み（`SessionStore.enforceConcurrencyLimit` が台帳の `max_concurrent_sessions` を参照し、上限超過時に古いセッションから失効させることを `test/session-store.test.ts`、`test/session-store-ledger.test.ts` で確認） | — |
| 無操作による自動ログアウト（`last_active_at` の判定）および絶対有効期限（`expires_at`）による失効が正しく機能すること | `src/sessions/store.ts`<br>`test/session-store.test.ts`<br>`test/session-store-ledger.test.ts` | ✓ 確認済み（`SessionStore.verify` で `expires_at` による期限切れ（`expired`）と `enforceIdleTimeout` による `last_active_at` 判定（`idle_timeout`）を実装し、`test/session-store.test.ts`、`test/session-store-ledger.test.ts` で確認） | — |
| 明示的なログアウト時や同時セッション数超過時に、セッションが正しく失効（`revoked_at` の記録）され以降利用不能になること | `src/sessions/store.ts`<br>`test/session-store.test.ts` | ✓ 確認済み（`SessionStore.logout` / `revoke` / `enforceConcurrencyLimit` で `revoked_at` を記録し、以後の `verify` が `revoked` / `limit_exceeded` で失敗することを `test/session-store.test.ts` で確認） | — |

---

## 2. クッキー

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| セッションクッキーに安全な属性（`HttpOnly`、`Secure`、適切な `SameSite` 属性および `Path`）が常に付与されていること | `src/sessions/cookie.ts`<br>`test/session-cookie.test.ts` | ✓ 確認済み（`buildSessionCookie` / `buildClearSessionCookie` が `Path=/; HttpOnly; Secure; SameSite=Lax` を常に付与することを `test/session-cookie.test.ts` で確認） | — |
| クッキーのスコープが各サービスのドメインごとに分離されており、不適切なクロスドメイン共有や漏えいが防がれていること | `src/sessions/cookie.ts`<br>`test/session-cookie.test.ts` | ✓ 確認済み（`Domain` 属性を付与しない `__Host-` プレフィックスにより送信先ホストに限定され、クロスドメイン共有されないことを `test/session-cookie.test.ts` で確認） | — |
| プレフィックス（`__Host-` や `__Secure-`）の付与など、クッキーインジェクションや改ざん防止の対策がなされていること | `src/sessions/cookie.ts`<br>`test/session-cookie.test.ts` | ✓ 確認済み（クッキー名を `__Host-tenkyu_session` とし、`Secure`・`Path=/`・`Domain` なしの `__Host-` 要件を満たすことを `test/session-cookie.test.ts` で確認） | — |

---

## 3. 確認コード

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| メールの確認コードおよび宛先メールアドレスが DB に平文で保持されず、鍵付きハッシュ（HMAC-SHA256 等）で保存・照合されていること | `migrations/0004_email_codes.sql`<br>`src/verifiers/email-code/code.ts`<br>`src/verifiers/email-code/issue.ts`<br>`test/email-code.test.ts`<br>`test/email-code-issue.test.ts`<br>`test/email-codes-table.test.ts` | ✓ 確認済み（`email_codes` に `destination_hash` と `code_hash` のみを持ち、`hashCode` / `hashDestination`（HMAC-SHA-256）と `timingSafeEqualHash` で保存・照合することを `test/email-code.test.ts`、`test/email-code-issue.test.ts` で確認） | — |
| 総当たり攻撃（ブルートフォース）防止のため、入力試行回数の上限（`attempt_count`）が検証され、上限到達時に無効化されること | `src/verifiers/email-code/verify.ts`<br>`test/email-code-verify.test.ts` | ✓ 確認済み（`verifyEmailCode` が条件付き `UPDATE` で `attempt_count` を加算し、`MAX_ATTEMPTS`（5回）到達時に `too_many_attempts` で無効化することを `test/email-code-verify.test.ts` で確認） | — |
| 確認コードの有効期限が短時間（例: 10〜15分等）に設定され、期限切れコードでの検証が拒絶されること | `src/verifiers/email-code/issue.ts`<br>`src/verifiers/email-code/verify.ts`<br>`test/email-code-verify.test.ts` | ✓ 確認済み（`CODE_TTL_SECONDS` を 10分（600秒）に設定し、`verifyEmailCode` が `expires_at <= now` を `expired` で拒絶することを `test/email-code-verify.test.ts` で確認） | — |
| 確認コードは検証成功時に即座に使用済み（`consumed_at` の記録）とされ、二重利用（リプレイ）が防止されていること | `src/verifiers/email-code/verify.ts`<br>`test/email-code-verify.test.ts` | ✓ 確認済み（`verifyEmailCode` が `consumed_at IS NULL` 条件付き `UPDATE` で即座に使用済みにし、同時入力や再利用を `consumed` で拒絶することを `test/email-code-verify.test.ts` で確認） | — |
| 同一宛先・同一IPからの過剰なコード再発行を防ぐレートリミットまたは発行間隔制限が設けられていること | `src/verifiers/email-code/issue.ts`<br>`src/routes/auth.ts`<br>`test/email-code-issue.test.ts` | 未対応（同一宛先の制限は `issueCode` の `ISSUE_RATE_LIMITS`（60秒1回・1時間5回）で実装済みだが、同一 IP からの発行制限が未実装） | [#258](https://github.com/autonomy-local/tenkyu/issues/258) |

---

## 4. Access

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| Worker が外部に直接公開されず、内部専用（`workers_dev = false`、公開ルートなし）として設定されていること | `wrangler.toml`<br>`infra/cloudflare/index.ts` | ✓ 確認済み（`wrangler.toml` の `workers_dev = false` / `preview_urls = false` および `infra/cloudflare/index.ts` の `WorkersScriptSubdomain`（`enabled: false`, `previewsEnabled: false`）で外部直公開を無効化） | — |
| 管理用・運用者向けの画面やエンドポイントが Cloudflare Access の認証ポリシーの背後に配置されていること | `infra/cloudflare/access.ts`<br>`infra/cloudflare/index.ts`<br>`src/index.ts`<br>`src/admin/host.ts`<br>`src/admin/access.ts`<br>`src/admin/ui.ts`<br>`test/admin-access.test.ts`<br>`test/admin-host.test.ts` | ✓ 確認済み（`infra/cloudflare/access.ts` で Access ポリシー・アプリと管理ホスト名を定義し、`src/index.ts` の `/admin/*` に `adminHostOnly` と `accessAuthFromEnv` を適用していることを `test/admin-access.test.ts`、`test/admin-host.test.ts` で確認） | — |
| engawa や Bunko などの連携サービスからのアクセスが Service Binding 経由に制限され、正しく呼び出し元が検証されていること | `src/index.ts`<br>`src/routes/contract.ts`<br>`test/service-binding.test.ts`<br>`test/contract-binding.test.ts` | ✓ 確認済み（`workers_dev = false` 等により Service Binding 経由で呼び出され、`/sessions/*` は `service` とセッションの一致を検証し、`/identities/register` は `IDENTITY_REGISTER_ALLOWED_SERVICES` で許可サービスを検証することを `test/service-binding.test.ts`、`test/contract-binding.test.ts` で確認） | — |

---

## 6. ログ

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| 標準出力・エラーログ等の運用ログに入力値（平文のメールアドレス、確認コード等の秘密・個人情報）が出力されないこと | `src/log.ts`<br>`test/log.test.ts` | ✓ 確認済み（`console` 出力を `src/log.ts` に集約し、許可項目制限（`Exact<T>`）とメール・6桁コードの伏せ字（`redact`）を行うことを `test/log.test.ts` で確認） | — |
| 認証監査ログ（`auth_events`）に入力値の平文列を持たず、イベント種別・識別子・時刻・結果のみが記録されていること | `migrations/0003_auth_events.sql`<br>`src/events/record.ts`<br>`test/auth-events-table.test.ts`<br>`test/events-record.test.ts` | ✓ 確認済み（`auth_events` は `email`/`code` 列を持たず `event_type`・`sub`・`service`・`amr`・`result`・`created_at` のみを記録することを `test/auth-events-table.test.ts`、`test/events-record.test.ts` で確認） | — |
| 保存期限を過ぎた古い認証ログ・セッション・確認コードレコードが定期的に削除・消去されること（データ保持制限の遵守） | `wrangler.toml`<br>`src/index.ts`<br>`src/retention/index.ts`<br>`test/retention.test.ts` | ✓ 確認済み（`wrangler.toml` の Cron Trigger と `src/index.ts` の `scheduled` から `purgeExpired` を日次実行し、期限切れレコードを削除することを `test/retention.test.ts` で確認） | — |

---

## 7. Content-Security-Policy（CSP）

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| ログイン・認証画面（`/auth/*`）の HTML 応答に CSP のヘッダー（現在は `Content-Security-Policy-Report-Only`）が付与されていること | `src/csp.ts`<br>`src/routes/auth.ts`<br>`src/ui/layout.tsx`<br>`test/csp.test.ts` | ✓ 確認済み（`getAuthCsp` が `<style>` 埋め込み用 SHA-256 ハッシュのみを許可する `style-src` を生成し、`/auth/*` の HTML 応答に付与することを `test/csp.test.ts` で確認） | [#312](https://github.com/autonomy-local/tenkyu/issues/312) |
| 管理画面（`/admin/*`）の HTML 応答に CSP のヘッダー（現在は `Content-Security-Policy-Report-Only`）が付与されていること | `src/csp.ts`<br>`src/admin/ui.ts`<br>`admin-ui/index.html`<br>`test/csp.test.ts` | ✓ 確認済み（`serveAdminUi` が HTML 応答に `ADMIN_CSP` を付与することを `test/csp.test.ts` で確認） | [#312](https://github.com/autonomy-local/tenkyu/issues/312) |
| ログイン・認証画面（`/auth/*`）で、インラインスクリプトと別オリジンのスクリプトの実行が遮断されていること（同一オリジンのスクリプトは `script-src 'self'` で許可する） | `src/csp.ts`（`CSP_HEADER`）<br>`src/routes/auth.ts` | 未確認（`Report-Only` の間は遮断しない。強制適用に切り替えてから確かめる） | [#312](https://github.com/autonomy-local/tenkyu/issues/312) |
| 管理画面（`/admin/*`）で、別オリジンのスクリプト・インラインスクリプト・インラインスタイルが遮断されていること（`/admin/assets/*` など同一オリジンのスクリプトは `script-src 'self'` で許可する） | `src/csp.ts`（`CSP_HEADER`）<br>`src/admin/ui.ts` | 未確認（`Report-Only` の間は遮断しない。強制適用に切り替えてから確かめる） | [#312](https://github.com/autonomy-local/tenkyu/issues/312) |

### CSP の値

- **ログイン・認証画面（`/auth/*`、`src/ui/`）**：
  ```text
  default-src 'self'; script-src 'self'; style-src 'self' 'sha256-<ビルド時生成スタイルシートの SHA-256>'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
  ```
  `src/ui/layout.tsx` は外部通信を避けるためビルド済み CSS（`src/ui/generated/styles.ts`）を `<style>` に埋め込む。`'unsafe-inline'` は使わず、`src/csp.ts` の `getAuthCsp` でその静的 CSS 文字列の SHA-256 ハッシュを計算して許可する。
- **管理画面（`/admin/*`、`admin-ui/`）**：
  ```text
  default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
  ```
  `admin-ui/` は Vite + Solid.js + vanilla-extract で外部 JS/CSS（`/admin/assets/*`）にビルドされ、インラインのスクリプト・スタイルを持たないため `'self'` のみで動作する。

### 段階的な導入と確かめ方

1. **段階的切り替え（`Report-Only` → 本番適用）**：新しく CSP を導入または厳格化するときは、まず `Content-Security-Policy-Report-Only` ヘッダーでテスト環境に配備し、ブラウザで操作して違反報告・コンソールエラー・`securitypolicyviolation` イベントが出ないことを確かめてから `Content-Security-Policy` ヘッダーに切り替える。
   - **現在の状態：`Report-Only`**（#312 の初回配備）。ヘッダー名は `src/csp.ts` の `CSP_HEADER` で一か所にまとめている。
   - 強制適用への切り替え：テスト環境（Bunko の転送を通ったログイン画面を含む）で違反が無いことを確かめたら、別の PR で `CSP_HEADER` を `"Content-Security-Policy"` に変え、`test/csp.test.ts` の期待値も同じ PR で入れ替える。
   - 注意：`Report-Only` の間は違反を報告するだけで遮断しない。XSS やクリックジャッキング（`frame-ancestors`）への守りは、強制適用に切り替えてから効く。
2. **手元での確かめ方**：
   - 単体テスト：`pnpm exec vitest run test/csp.test.ts` で、ログイン画面（`/auth/login`・`/auth/code`・`/auth/logout`・エラー再表示）と管理画面（`/admin/*`）の HTML 応答に `CSP_HEADER`（現在は `Content-Security-Policy-Report-Only`）のヘッダーが付くこと、および `<style>` の SHA-256 ハッシュが一致することを確かめる。
   - 実ブラウザ確認：`wrangler dev` を起動し、Playwright 等でログイン画面および管理画面（ビルド済み `admin-ui/dist`）を開き、`securitypolicyviolation` イベントおよびコンソールエラーが 0 件であることを確かめる。
