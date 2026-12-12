# 0013. OSS 基盤と自社基盤の Cloudflare アカウント分割

- 日付: 2026-12-11
- 状態: 提案
- 関連: #307、#309、#310、ADR 0003、ADR 0008、ADR 0012、ADR 0017、autonomy-local/bunko#159

## 背景

2026-12-16 の本稼働（M2）では、テスト環境（`tenkyu-staging`）と本番（`tenkyu`）を 1 つの Cloudflare アカウントの中で Worker・D1・ホスト名の名前と Pulumi スタックで分ける（#309）。

しかし、Tenkyu は本人確認を受け持つ基盤であり、長期的なセキュリティ境界（誤操作・API トークン・メンバー権限の波及防止）と、OSS の基盤（Tenkyu など）と自社のクローズドな基盤（Mizucho・Bunko など）の運用・課金・アクセス制御を分ける観点から、同じアカウントに同居させ続けるべきではない。

一方、現状は各サービス（Bunko、engawa）から Tenkyu への呼び出し（`docs/contract.md`）および Tenkyu から Bunko の `MizuchoLedger` への呼び出し（`LEDGER`、#307、`docs/ledger-contract.md`）が Cloudflare Workers の Service Binding に依存している。Service Binding は同じアカウント内の Worker 間でしか結べないため、アカウントを分けるにあたり以下の設計と移行手順を定める必要がある（実施は M2 本稼働後の M4）。

## 決めたこと

本稼働（12/16）後に、**OSS 用アカウント（Tenkyu）と自社用アカウント（Mizucho・Bunko 等）を分割**し、アカウントを跨ぐ呼び出しは **Workers カスタムドメイン経由の HTTPS ＋ アプリ層 HMAC-SHA-256 署名（エッジ保護に Access Service Token を補助併用）** に置き換える。

### 1. アカウントの分け方と移す順

#### アカウント構成

| 段階 | OSS 基盤（Tenkyu） | 自社基盤（Mizucho・Bunko 等） | テスト環境と本番の扱い |
| --- | --- | --- | --- |
| 第1段階（M4 初手） | OSS 用アカウント（新規） | 自社用アカウント（既存） | 各アカウント内で `staging` と `production` を名前・Pulumi スタック・最小権限 API トークンで分離（#309 と同じ方式） |
| 第2段階（必要時） | OSS 本番 / OSS テスト | 自社本番 / 自社テスト | 誤操作の完全遮断や課金分離が要る段階で、本番とテストもアカウント単位（計4アカウント）へ分離 |

- すべてのアカウントで Pulumi スタック（`accountId`・状態・暗号化パスフレーズ）と Cloudflare API トークンを分離する。
- ライセンス変更やリポジトリ分割の要否は本 ADR の範囲外とし、人の判断に委ねる。

#### 移す順

1. **テスト環境（`staging`）を先に新アカウントへ立てる**
   - OSS 用アカウントに `tenkyu-staging` と `tenkyu-db-staging` を新規構築し、自社用アカウントの Bunko（staging）との間でアカウント間通信・Access・Resend・秘密の値の疎通を検証する。
2. **本番（`production`）をメンテナンスウィンドウで切り替える**
   - テスト環境で疎通と切り戻し手順を確認したうえで、本番の D1 データ移行・カスタムドメイン切り替え・呼び出し元の向き先変更を実施する。
   - 旧アカウントの `tenkyu` は一定の切り戻し猶予期間を置いたあと停止・削除する（D1 の `protect` を外して整理）。

### 2. アカウントをまたぐ呼び方と認証

Service Binding の代わりに **Workers カスタムドメイン（HTTPS、TLS 1.3 ハイブリッド鍵共有 X25519MLKEM768）** 経由の `fetch` を使う。

| 経路 | 現状（同一アカウント） | 分割後（アカウント間） |
| --- | --- | --- |
| サービス（Bunko 等）→ Tenkyu | Service Binding（`AUTH`） | Tenkyu 内部 API 用カスタムドメインへの HTTPS `fetch` |
| Tenkyu → Bunko（`MizuchoLedger`） | Service Binding（`LEDGER`、`entrypoint: MizuchoLedger`） | Bunko 台帳 API 用カスタムドメインへの HTTPS `fetch`（`docs/ledger-contract.md` の JSON 契約を HTTP で提供） |
| ブラウザ → `/auth/*`（`docs/contract.md` 1.3） | サービス Worker が Service Binding で転送 | M3（ADR 0012 案D：クッキー廃止・`fetch` 描画）移行後はブラウザから Tenkyu ホストへの直接通信へ寄せる方針とし、過渡期のみプロキシを維持 |

#### 相互認証の方式（ADR 0008・ADR 0012 との整合）

- **主認証：共有秘密鍵による HMAC-SHA-256 リクエスト署名**
  - 送信側は `X-Tenkyu-Service`（呼び出し元識別子）、`X-Timestamp`（UNIX 秒）、`X-Nonce`（乱数）、`X-Signature`（時刻・ノンス・メソッド・パス・本文ハッシュ等に対する HMAC-SHA-256）を付与し、受信側で時刻窓（例：±60 秒）と署名を検証する。
  - 対称ハッシュ（SHA-256）のみに依存するため、ADR 0008 の PQC 方針（古典的公開鍵暗号を増やさない）と完全に整合し、Workers 上での計算負荷も小さい。
  - 鍵は呼び出し元サービスごとに分け、2 世代（現行・前版）を Pulumi の `config set --secret` で双方のアカウントへ配布して無停止ローテーションできるようにする。
  - `POST /identities/register` の `IDENTITY_REGISTER_ALLOWED_SERVICES` 等による認可も、署名検証済みのサービス識別子に紐づける。
- **エッジ防御（補助）：Cloudflare Access Service Token**
  - 内部 API 用カスタムドメインに Cloudflare Access ポリシー（`non_identity`、Service Token 許可）を掛け、`CF-Access-Client-Id` / `CF-Access-Client-Secret` を必須にして一般インターネットからの到達をエッジで遮断する。
  - ただし Access が発行する `Cf-Access-Jwt-Assertion` は RS256（ADR 0008 の「受け入れる残る危険」）であるため、アプリ層の認証を Access JWT に単独依存させず、上記の HMAC-SHA-256 署名を正とする。
- **mTLS を主認証にしない理由**：Cloudflare 標準の mTLS（API Shield / Access）は ECDSA P-256 や RSA 等の古典的公開鍵証明書に依存するため、ADR 0008 の方針に沿って採用しない。
- **ML-DSA-87 署名付きトークンの位置づけ**：`SIGNING_KEY_JWK` と同じ WebCrypto（`webcrypto_modern_algorithms`）で非対称署名も可能だが、署名長（4,627 バイト）と毎回の検証負荷が大きいため、1 対数サービスの閉じた内部通信では HMAC-SHA-256 を優先し、非対称検証が必須となった場合の将来選択肢とする。

### 3. 各リソースの移し方と止める時間の見積もり

| 対象 | 移し方 | 注意点 |
| --- | --- | --- |
| **D1（`tenkyu-db`）** | メンテナンスウィンドウ中に書き込みを止め、`wrangler d1 export tenkyu-db --remote` で SQL を書き出し、新アカウントでマイグレーション適用済みの D1 へ `wrangler d1 execute` で投入する | スプリットブレインを防ぐため旧側の書き込みを止めてから書き出す。書き出しファイルにはメールハッシュ等が含まれるため暗号化領域にのみ一時保存し、投入後ただちに削除する |
| **ホスト名（DNS・カスタムドメイン）** | 認証用サブドメイン（例：`auth.example.org`）のゾーンを OSS 用アカウントへ委任（または新アカウントへゾーンを複製し NS 切り替え）。事前に TTL を 60〜300 秒へ下げておき、切り替え時は旧 Worker をメンテナンス応答にする | 親ドメイン（自社サービス側）の DNS に影響を出さないよう、Tenkyu 用ドメインを分離して委任する構成を推奨 |
| **Cloudflare Access** | `infra/cloudflare/access.ts` により Pulumi で新アカウント側に `ZeroTrustAccessPolicy`・`ZeroTrustAccessApplication`・`WorkersCustomDomain` を新規作成する | `ACCESS_AUD` と `ACCESS_TEAM_DOMAIN` がアカウントごとに変わるため、新スタックの値で Worker の vars を更新する。IdP 設定も新 Zero Trust チーム側で事前に揃える |
| **Resend** | 送信元ドメインの DNS（SPF・DKIM・DMARC・MX）を維持したまま、新アカウント用に「Sending access（ドメイン限定）」の新しい `RESEND_API_KEY` を発行して投入する | 移行完了と旧環境停止を確認した後に旧 API キーを失効させ、新旧でキーを共用しない |
| **秘密の値（Secrets）** | `EMAIL_HASH_KEY`、`PAIRWISE_KEY`、`SIGNING_KEY_JWK`（および `SIGNING_KEY_JWK_PREVIOUS`）は既存の値をそのまま新アカウントの Pulumi スタックへ `config set --secret` で移行する。`RESEND_API_KEY` とアカウント間 HMAC 鍵は新規発行する | `EMAIL_HASH_KEY` を変えると既存利用者がログインできなくなり、`PAIRWISE_KEY` を変えると外部連携の `sub` が変わるため必ず引き継ぐ |

#### 止める時間（ダウンタイム）の見積もり

事前準備（新アカウント作成、Pulumi スタック構築、空 D1 作成とマイグレーション、Access・IdP・Resend 新キー準備、`staging` での結合確認）は**無停止**で行える。

本番の切り替えに必要な停止時間は **15〜30 分（計画メンテナンス枠としては余裕を見て 1 時間）** を見積もる。

1. 旧 Tenkyu のメンテナンス応答化と進行中処理の鎮静化：約 3〜5 分
2. D1 のエクスポート・新アカウント側へのインポート・行数・最新イベント確認：約 5〜10 分（データ量により増減）
3. カスタムドメイン／呼び出し元サービスの接続先切り替え・疎通確認（6桁コード送信〜ログイン、管理画面 Access、`MizuchoLedger` 連携）：約 5〜15 分

- **切り戻し基準**：30 分以内に正常稼働を確認できない場合は、旧 Tenkyu のメンテナンス解除と呼び出し先の戻しにより旧環境へ切り戻す。

## 理由

- 12/16 本稼働前は M2 の確実性を最優先とし（#309）、アカウント分割を M4 に分離することでリリースリスクを抑える。
- Service Binding の代替に「HTTPS（X25519MLKEM768）＋ HMAC-SHA-256 署名（＋ Access Service Token 補助）」を採ることで、ADR 0008 の PQC 方針（古典的公開鍵暗号を増やさない）を守りつつ、Workers 間の低遅延・低負荷な相互認証を実現できる。
- D1 を静止点エクスポート／インポートで移すことで、`identities`・`sessions`・`auth_events` の不整合やスプリットブレインを防げる。

## 検討した他の案

- **同一アカウントのまま API トークンと権限だけで分け続ける**：短期（M2）はこれでよいが、OSS 基盤と自社基盤の境界・課金・アカウント侵害時の影響範囲を分離できないため長期では採らない。
- **アカウント間の通信に Cloudflare 標準の mTLS を使う**：ECDSA / RSA の古典的公開鍵証明書に依存し ADR 0008 と衝突するため採らない。
- **アカウント間の認証を Access Service Token（＋ Access JWT 検証）だけに頼る**：Access JWT が RS256（ADR 0008 の残る危険）であるため、主認証にはせずエッジの補助防御に留める。
- **アカウント間の通信すべてに ML-DSA-87 署名を使う**：PQC 準拠だが署名サイズ（4,627 バイト）と検証コストが大きいため、1 対数サービスの内部連携では HMAC-SHA-256 を第一選択とし、将来の選択肢として残す。
- **無停止で新旧 D1 に二重書き込み（デュアルライト）して移行する**：認証基盤で主体・セッション状態の不整合が起きるリスクが高いため採らない。

## 覆す条件

- Cloudflare がアカウントを跨ぐ Service Binding または D1 の公式ライブ移行機能を提供したとき。
- Cloudflare Access の JWT や mTLS が PQC（ML-DSA 等）に完全対応し、アプリ層で HMAC 署名を維持する利点がなくなったとき（ADR 0008 の見直し時期と連動）。
- 呼び出し元サービスが増え、共有鍵（HMAC）の配布・ローテーション運用が煩雑になったとき（ML-DSA-87 署名付きトークンへの移行を再検討する）。
- サービス要件上、15〜30 分の計画停止が許容できなくなったとき（段階移行や読み取り専用の縮小運転を設計する）。
