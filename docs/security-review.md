# セキュリティレビュー チェックリスト

本稼働の前にアカウント基盤の実装を確かめるためのセキュリティ観点のチェックリストです（2026-12-03 確認）。
関連する設計・方針: [SECURITY.md](../SECURITY.md)、[ADR 0001](decisions/0001-セキュリティと扱うデータ.md)、[ADR 0002](decisions/0002-認証と認可.md)、[ADR 0004](decisions/0004-可観測性と運用の初手.md)、[ADR 0017](decisions/0017-Tenkyu（Account基盤）の初手.md)、[データベーススキーマ](schema.md)。

---

## 1. セッション

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| サーバー側でセッション状態を保持し、クライアントに渡すセッショントークンの平文を DB に保存せず暗号学的ハッシュで照合していること | `migrations/0002_sessions.sql`<br>`src/sessions/store.ts`<br>`src/sessions/token.ts`<br>`test/session-token.test.ts`<br>`test/session-store.test.ts` | ✓ 確認済み（SHA-256 ハッシュを `sessions.id` として保存・照合） | |
| 主体（`sub`）およびサービスごとの同時アクティブセッション数の上限が正しく検証・強制されること | `src/sessions/store.ts`<br>`test/session-store-ledger.test.ts`<br>`test/e2e-login-logout.test.ts` | ✓ 確認済み（`enforceConcurrencyLimit` で超過分を失効） | |
| 無操作による自動ログアウト（`last_active_at` の判定）および絶対有効期限（`expires_at`）による失効が正しく機能すること | `src/sessions/store.ts`<br>`test/session-store.test.ts`<br>`test/session-store-ledger.test.ts` | ✓ 確認済み（`expires_at` と `idle_timeout_seconds` を検証し `last_active_at` を更新） | |
| 明示的なログアウト時や同時セッション数超過時に、セッションが正しく失効（`revoked_at` の記録）され以降利用不能になること | `src/sessions/store.ts`<br>`test/session-store.test.ts`<br>`test/auth-logout.test.ts` | ✓ 確認済み（`logout`・`revoke`・上限超過時に `revoked_at` を記録） | |

---

## 2. クッキー

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| セッションクッキーに安全な属性（`HttpOnly`、`Secure`、適切な `SameSite` 属性および `Path`）が常に付与されていること | `src/sessions/cookie.ts`<br>`test/session-cookie.test.ts` | ✓ 確認済み（`Path=/; HttpOnly; Secure; SameSite=Lax` を付与） | |
| クッキーのスコープが各サービスのドメインごとに分離されており、不適切なクロスドメイン共有や漏えいが防がれていること | `src/sessions/cookie.ts`<br>`test/session-cookie.test.ts` | ✓ 確認済み（`Domain` 属性を付けず要求元ホストに限定） | |
| プレフィックス（`__Host-` や `__Secure-`）の付与など、クッキーインジェクションや改ざん防止の対策がなされていること | `src/sessions/cookie.ts`<br>`src/ui/csrf.ts`<br>`src/ui/pending-login.ts`<br>`test/session-cookie.test.ts`<br>`test/csrf.test.ts` | ✓ 確認済み（`__Host-tenkyu_session` プレフィックスを使用） | |

---

## 3. 確認コード

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| メールの確認コードおよび宛先メールアドレスが DB に平文で保持されず、鍵付きハッシュ（HMAC-SHA256 等）で保存・照合されていること | `migrations/0004_email_codes.sql`<br>`src/verifiers/email-code/code.ts`<br>`src/verifiers/email-code/issue.ts`<br>`test/email-code.test.ts`<br>`test/email-code-issue.test.ts` | ✓ 確認済み（`hashCode`・`hashDestination` で HMAC-SHA-256 保存、定数時間比較） | |
| 総当たり攻撃（ブルートフォース）防止のため、入力試行回数の上限（`attempt_count`）が検証され、上限到達時に無効化されること | `src/verifiers/email-code/verify.ts`<br>`test/email-code-verify.test.ts` | ✓ 確認済み（`MAX_ATTEMPTS = 5` を条件付き `UPDATE` で強制） | |
| 確認コードの有効期限が短時間（例: 10〜15分等）に設定され、期限切れコードでの検証が拒絶されること | `src/verifiers/email-code/issue.ts`<br>`src/verifiers/email-code/verify.ts`<br>`test/email-code-verify.test.ts` | ✓ 確認済み（`CODE_TTL_SECONDS = 600` = 10分、`expires_at > now` を検証） | |
| 確認コードは検証成功時に即座に使用済み（`consumed_at` の記録）とされ、二重利用（リプレイ）が防止されていること | `src/verifiers/email-code/verify.ts`<br>`test/email-code-verify.test.ts` | ✓ 確認済み（`consumed_at IS NULL` の条件付き `UPDATE` で一度きり） | |
| 同一宛先・同一IPからの過剰なコード再発行を防ぐレートリミットまたは発行間隔制限が設けられていること | `src/verifiers/email-code/issue.ts`<br>`src/routes/auth.ts`<br>`test/email-code-issue.test.ts` | △ 一部未対応（同一宛先の制限は 60秒1回・1時間5回で実装済み。同一 IP の制限が未実装） | #258 |

---

## 4. パスキー

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| WebAuthn の登録および認証時に、Origin、RP ID、および Challenge が暗号学的に厳格に検証されていること | `src/verifiers/passkey/register.ts`<br>`src/verifiers/passkey/authenticate.ts`<br>`test/passkey-register.test.ts`<br>`test/passkey-authenticate.test.ts` | ✓ 確認済み（`@simplewebauthn/server` で `expectedChallenge` / `expectedOrigin` / `expectedRPID` を検証） | |
| 認証・登録の Challenge が暗号学的に安全に生成され、ワンタイムかつ有効期限付きで検証されていること（リプレイ攻撃の防止） | `src/verifiers/passkey/challenge.ts`<br>`test/passkey-challenge.test.ts` | ✓ 確認済み（乱数生成・期限付き・検証前に `consumeChallenge` で一度だけ消費） | |
| パスキーの公開鍵およびクレデンシャル情報が主体（`sub`）に紐づいて `identities` に安全に管理・保存されていること | `migrations/0001_identities.sql`<br>`migrations/0006_passkeys.sql`<br>`src/verifiers/passkey/register.ts`<br>`src/verifiers/passkey/manage.ts`<br>`test/passkey-register.test.ts`<br>`test/passkey-manage.test.ts` | ✓ 確認済み（`identities` の一意制約と `passkeys` 表で `sub` に紐づけ） | |
| ユーザー検証（User Verification: 生体認証やPIN）の要求方針が意図どおりに適用されていること | `src/verifiers/passkey/register.ts`<br>`src/verifiers/passkey/authenticate.ts`<br>`test/passkey-register.test.ts`<br>`test/passkey-authenticate.test.ts` | ✓ 確認済み（既定 `DEFAULT_USER_VERIFICATION = "required"` を適用） | |

---

## 5. Access

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| Worker が外部に直接公開されず、内部専用（`workers_dev = false`、公開ルートなし）として設定されていること | `wrangler.toml`<br>`infra/cloudflare/index.ts` | △ 一部未対応（`wrangler.toml` は `workers_dev = false`・`preview_urls = false` 設定済み。Pulumi 側の Worker 設定が未実装） | #63 |
| 管理用・運用者向けの画面やエンドポイントが Cloudflare Access の認証ポリシーの背後に配置されていること | `src/admin/access.ts`<br>`src/admin/host.ts`<br>`src/index.ts`<br>`infra/cloudflare/index.ts`<br>`test/admin-access.test.ts`<br>`test/admin-host.test.ts` | △ 一部未対応（Worker 側のホスト限定・Access JWT 検証は実装済み。Pulumi 側の Access アプリ・ポリシー作成が未実装） | #81 |
| engawa や Bunko などの連携サービスからのアクセスが Service Binding 経由に制限され、正しく呼び出し元が検証されていること | `src/routes/contract.ts`<br>`src/contract.ts`<br>`test/contract-binding.test.ts`<br>`test/service-auth-forward.test.ts` | ✓ 確認済み（`X-Tenkyu-Service` 検証を必須化。Pulumi 側の Service Bindings 定義は #63） | |

---

## 6. ログ

| 項目 | 見る場所 | 結果 | Issue |
| --- | --- | --- | --- |
| 標準出力・エラーログ等の運用ログに入力値（平文のメールアドレス、確認コード等の秘密・個人情報）が出力されないこと | `src/log.ts`<br>`test/log.test.ts` | ✓ 確認済み（`ALLOWED_KEYS` 制限と `redact` によるマスクを実装） | |
| 認証監査ログ（`auth_events`）に入力値の平文列を持たず、イベント種別・識別子・時刻・結果のみが記録されていること | `migrations/0003_auth_events.sql`<br>`src/events/record.ts`<br>`test/auth-events-table.test.ts`<br>`test/events-record.test.ts` | ✓ 確認済み（平文メール・コード列なし、`event_type`/`sub`/`service`/`amr`/`result`/`created_at` のみ記録） | |
| 保存期限を過ぎた古い認証ログ・セッション・確認コードレコードが定期的に削除・消去されること（データ保持制限の遵守） | `src/retention/index.ts`<br>`src/index.ts`<br>`wrangler.toml`<br>`test/retention.test.ts` | ✓ 確認済み（Cron Trigger で `purgeExpired` を日次実行） | |
