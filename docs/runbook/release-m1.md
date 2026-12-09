# M1 リリース手順書（配備・載せ替え・戻し方）

最小構成の稼働から最初の導入先に渡すまで（どちらも 2026-12-16。#281）の間に、本番と同じ手順で配備と検証を実施するための手順書です。

---

## 1. 配備の手順

配備の考え方および役割分担の原則は [docs/deploy.md](../deploy.md)（および [ADR 0003](../decisions/0003-リポジトリ・秘密情報・デプロイ.md), [ADR 0017](../decisions/0017-Tenkyu（Account基盤）の初手.md)）に基づきます。

### 役割分担と基本原則
- **Pulumi**: D1 データベース、Cloudflare Access ポリシー、Worker の基本設定、Service Bindings の結び付け、秘密の値の宣言。
- **wrangler**: Worker アプリケーションコードの配備、D1 マイグレーションの適用。
- **配備順序（厳守）**: 複数サービスが連携する構成において、依存関係の上流となる **Tenkyu（auth Worker）を常に先行して配備** し、その後に呼び出し側の各サービス（Bunko、engawa 等）を配備します。Bunko とつなぐときは **Tenkyu の Pulumi → D1 のマイグレーション → Tenkyu → Bunko** の順に進めます。
  - **初回の相互バインド時の注意**: Tenkyu が台帳として Bunko の `MizuchoLedger`（`LEDGER`）を呼ぶため、初回配備時だけは双方の Worker が未作成の状態を解消する必要があります。先に `ledgerServiceName` 未設定（仮コード `allowPlaceholderWorker: true` 可）で Tenkyu Worker を作成 → Bunko（`web`）を配備 → Tenkyu に `principalsBackend = "mizucho"`・`ledgerServiceName = "web"`・`ledgerEntrypoint = "MizuchoLedger"` を設定して Pulumi 更新・本体配備、の順で進めます（詳細は [docs/deploy.md](../deploy.md#bunkomizucholedgerとつなぐときの初回配備順)）。

```
[Tenkyu (auth Worker)] (先に配備)
        ▲
        │ Service Binding
[呼ぶ側のサービス] (後から配備: Bunko, engawa など)
```

### 配備の実行手順

1. **Tenkyu のインフラ構成の適用（Pulumi）**:
   - Pulumi CLI を用いて D1 データベースや Service Bindings、秘密の値等の設定を適用・確認します。
   ```sh
   just infra-up cloudflare <スタック名>
   ```
2. **D1 のマイグレーション前時点の控えとマイグレーション適用（wrangler）**:
   - 問題発生時に戻せるよう、マイグレーションを当てる前に Time Travel の時点（ブックマーク）を控えておきます。
   ```sh
   wrangler d1 time-travel info tenkyu-db
   ```
   - 最新のスキーマ変更を反映するため、Tenkyu の D1 に対してマイグレーションを実行します。
   ```sh
   wrangler d1 migrations apply tenkyu-db --remote
   ```
3. **Tenkyu（auth Worker）の配備（wrangler）**:
   - Pulumi で設定した vars や秘密の値を消さないよう `--keep-vars` を付けて Tenkyu のアプリケーションコードを配備します。
   ```sh
   npx wrangler deploy --keep-vars
   ```
4. **呼び出し側サービス（Bunko 等）の配備**:
   - Tenkyu の `/healthz` を確認後、Bunko 側のコード配備を実施します。

### 配備の後に確かめること

1. **`/healthz` の応答確認**:
   - Tenkyu の `/healthz` が正常応答（HTTP 200）を返すことを確認します。
2. **Bunko からのログイン確認**:
   - Bunko の画面からログインを開始し、Service Binding 経由で Tenkyu のログイン画面が開き、6桁のコードでログインして Bunko に戻れることを確認します。

---

## 2. 載せ替えの手順

#268 の決定（2026-12-03）に従い、既存の Firebase Auth 利用者の**載せ替え（`import-firebase`）は行いません**。

- **新規登録（元の主体とはつながない）**: PoC の利用者は、リリース後にメールの6桁のコードで新しく登録します。Firebase 上の**元の主体とはつながない**方針とします。
- **Firebase ログインの停止**: ADR 0008・#268 に従い、移行期間を置かず**リリースの時点で `FIREBASE_ENABLED = "false"`（`wrangler.toml` の既定値）として Firebase でのログインを停止**します。
- **利用者への説明**: 6桁のコードでの再登録およびログイン方法の案内は**弊社が対面で行います（自動メールでの案内は送りません）**。

---

## 3. 戻し方

配備中に問題が発生した場合のロールバック手順です。

### 1. Worker コードの切り戻し
- wrangler のデプロイメント履歴を確認し、直前の正常稼働バージョンへロールバックします。
  ```sh
  wrangler rollback
  ```

### 2. D1 の戻し方（Time Travel）
- D1 のマイグレーションやデータ変更に問題がある場合は、マイグレーション前に控えておいた Time Travel の時点（ブックマーク、またはマイグレーション前のタイムスタンプ）へ復元します。
  ```sh
  wrangler d1 time-travel restore tenkyu-db --bookmark=<マイグレーション前に控えたブックマーク>
  ```
  - ブックマークの代わりに日時で指定する場合は `--timestamp=<ISO 8601 形式の日時>` を使用します。

### 3. インフラ構成の切り戻し
- Pulumi の変更に問題がある場合は、直前の正常なコミット／スタック状態に戻して `just infra-up cloudflare <スタック名>` を適用します。

---

## 4. 確かめる項目

本番リハーサルおよび受託前検証において確認する必須項目の一覧です。

| 項目 | 確認内容 | 日付 | 結果 |
| --- | --- | --- | --- |
| 配備 | Tenkyu の Pulumi → D1 のマイグレーション → Tenkyu → Bunko の順で配備でき、`/healthz` が応答すること | | |
| 戻し方 | `wrangler rollback` による Worker の切り戻しと、`wrangler d1 time-travel` による D1 の復元ができること | | |
| Bunko とのつなぎ | Bunko からのログイン（6桁のコードでの登録・ログイン）、招待、セッション検証が一連の流れで問題なく動くこと | | |
| メールの先読み | メール送信サービス（Resend）経由の確認コードや認証メールにおいて、セキュリティ機構（Microsoft Defender の Safe Links 等）による先読みでコードが無効化・消費されないこと（ADR 0017 実装上の注意 3） | | |
