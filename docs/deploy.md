# 配備（デプロイ）

fork した人が同じ構成を自分の Cloudflare アカウントに立てられるようにするための、配備の考え方と手順の骨子です。
関連する決定事項は [ADR 0003](decisions/0003-リポジトリ・秘密情報・デプロイ.md) および [ADR 0017](decisions/0017-Tenkyu（Account基盤）の初手.md) を参照してください。

## Pulumi と wrangler の役割分担

インフラ構成（IaC）には Pulumi を使い、Worker のコード配備やデータベースマイグレーションの適用には wrangler を使います。

| ツール | 受け持つもの | 理由・備考 |
| --- | --- | --- |
| **Pulumi** | ・D1 データベースの作成・管理<br>・Worker の基本設定（ルーティング等）<br>・Service Bindings の結び付け<br>・秘密の値（シークレット）の宣言<br>・Cloudflare Access ポリシー | インフラ構成の再現性とポータビリティを確保するため（ADR 0017）。設定の正本を特定のクラウドの独自形式に寄せず IaC で管理する |
| **wrangler** | ・Worker コードの配備<br>・D1 マイグレーションの適用（`wrangler d1 migrations apply`） | アプリケーションコードのビルド・デプロイやマイグレーション実行に特化して利用する（ADR 0003） |

## 配備の順番

複数サービスが連携する構成において、配備の順番は**Tenkyu（auth Worker）が先**、**呼び出し側のサービス（engawa、Bunko など）がそのあと**です。

```
[Tenkyu (auth Worker)] (先に配備)
        ▲
        │ Service Binding
[呼ぶ側のサービス] (後から配備: engawa, Bunko など)
```

### 理由
- Tenkyu は各サービスから Service Binding 経由で呼び出される認証基盤・共有コンポーネントです。
- 呼び出し先のリソースが存在しないと呼び出し側のバインドや通信が成立しないため、依存関係の上流となる Tenkyu を常に先行して配備します。
- 後方互換性を保ちながら Tenkyu を先行更新することで、呼び出し元サービスの中断を防ぎます（ADR 0017）。

### Bunko（MizuchoLedger）とつなぐときの初回配備順

Tenkyu が主体の台帳として Bunko の `MizuchoLedger`（`LEDGER` バインディング）を呼ぶ構成では、Tenkyu と Bunko が**互いに Service Binding で参照し合う**ため、どちらの Worker も存在しない初回だけは片方を仮の状態で先に作成する必要があります。

- Bunko とつなぐときの Pulumi 設定値：
  - `principalsBackend = "mizucho"`
  - `ledgerServiceName = "web"`（Bunko の Worker 名）
  - `ledgerEntrypoint = "MizuchoLedger"`
- 初回の配備の順：
  1. **Tenkyu の仮作成**：`ledgerServiceName` を空（または `principalsBackend = "d1"`、`allowPlaceholderWorker: true`）にした状態で `just infra-up cloudflare <スタック名>` を実行し、Tenkyu の Worker（仮コードでも可）と D1 を先に作成する（Tenkyu が先に存在しないと Bunko の Service Binding が通らないため）
  2. **Bunko の配備**：Bunko 側（Worker 名 `web`、`MizuchoLedger` エントリポイントを含む）を配備する
  3. **Tenkyu の本設定反映とコード配備**：Tenkyu の Pulumi 設定に `principalsBackend = "mizucho"`、`ledgerServiceName = "web"`、`ledgerEntrypoint = "MizuchoLedger"` を設定して `just infra-up cloudflare <スタック名>` を実行し、続けて D1 マイグレーションと `npx wrangler deploy --keep-vars` で Tenkyu 本体を配備する

---

## 手順

> 各手順の具体的なコマンドや詳細設定は、今後の Issue で順次整備します。

### Pulumi の準備

配備先の構成は `infra/cloudflare/`（Pulumi、TypeScript）にあります。D1 データベース、Worker の設定（`tenkyu` / `tenkyu-staging`、`workers.dev` とプレビュー URL の無効化、Cron Trigger `30 18 * * *`）、Service Bindings（`DB`、`LEDGER`）、環境変数・秘密の値を管理します（Cloudflare Access は #81 で足します）。

#### テスト環境（staging）と本番（production）の分け方

1つの Cloudflare アカウントの中で、Worker・D1・ホスト名の**名前**と Pulumi のスタックでテスト環境と本番を分けます（#309）。本番の操作には、本番だけに権限を絞った別の API トークンを使います。

| 項目 | テスト環境（`staging`） | 本番（`production`） | 置き場所 |
| --- | --- | --- | --- |
| Pulumi スタック | `staging`（`Pulumi.staging.yaml`） | `production`（`Pulumi.production.yaml`） | `infra/cloudflare/`（`.gitignore` 済み） |
| Worker 名 | `tenkyu-staging` | `tenkyu` | `wrangler.toml`（`[env.staging]` / 既定）・`workerName` |
| D1 名 | `tenkyu-db-staging` | `tenkyu-db` | `wrangler.toml`（`[env.staging]` / 既定）・`databaseName` |
| D1 `database_id` | Pulumi 出力 `d1DatabaseId` | Pulumi 出力 `d1DatabaseId` | リポジトリには仮値 `0000...` のみ置き、実 ID は Pulumi 出力をローカルで反映（コミットしない） |
| ビルドコマンド | `pnpm install --frozen-lockfile && pnpm run build && npx wrangler deploy --env staging --dry-run --outdir dist/worker` | `pnpm install --frozen-lockfile && pnpm run build && npx wrangler deploy --dry-run --outdir dist/worker` | `admin-ui/dist/`・`dist/worker/`（`.gitignore` 済み） |
| インフラ反映 | `just infra-up cloudflare staging` | `just infra-up cloudflare production` | `infra/cloudflare/` |
| マイグレーション | `npx wrangler d1 migrations apply tenkyu-db-staging --env staging --remote` | `npx wrangler d1 migrations apply tenkyu-db --remote` | `migrations/` |
| コード配備 | `npx wrangler deploy --env staging --keep-vars` | `npx wrangler deploy --keep-vars` | `wrangler.toml` |
| レート制限の namespace | `1002` | `1001` | `wrangler.toml`（`[[env.staging.ratelimits]]` / 既定）・`loginRateLimitNamespaceId` |

> 呼び出し側（Bunko 等）の `services` バインディングも、テスト環境では `tenkyu-staging`、本番では `tenkyu` に向けて分けます。

1. 開発シェルに入る：`nix develop`（既定のシェル。手順 6・9 の `pnpm` と Node が入る `ts` と、Pulumi の CLI が入る `cloud` の両方を含む。Pulumi の CLI が入り、状態の置き場所 `PULUMI_BACKEND_URL` がリポジトリの `.pulumi-state/` になる。[environment.md](environment.md)）
2. 状態の暗号化の合言葉を決めて入れる：`export PULUMI_CONFIG_PASSPHRASE=...`（`.envrc.local` に置く。リポジトリに入れない）
3. Cloudflare の API トークンを作って入れる：`export CLOUDFLARE_API_TOKEN=...`。権限は「D1：編集」および「Workers スクリプト：編集」に絞る（本番用とテスト環境用でトークンを分ける）
4. スタックを作る（例：`staging` / `production`）：
   ```sh
   cd infra/cloudflare
   cp Pulumi.example.yaml Pulumi.staging.yaml   # Pulumi.<スタック名>.yaml は .gitignore 済み
   pulumi stack init staging                    # 写した後に作る（暗号化の salt が同じファイルに足される）
   pulumi config set accountId <アカウントの ID> --stack staging
   pulumi config set workerName tenkyu-staging --stack staging
   pulumi config set databaseName tenkyu-db-staging --stack staging
   pulumi config set loginRateLimitNamespaceId 1002 --stack staging
   ```
   本番は `production` スタックを同じ手順で作り、`workerName`・`databaseName`・`loginRateLimitNamespaceId` は既定（`tenkyu`・`tenkyu-db`・`1001`）のままにします。以下の手順の `<スタック名>` は `staging` か `production`、Wrangler の環境は上の表のとおりです（テスト環境は `--env staging` を付け、本番は付けません）。
   主な設定項目（`Pulumi.example.yaml` 参照）：

   | 設定 | 中身 | 既定 |
   | --- | --- | --- |
   | `accountId` | Cloudflare のアカウントの ID（必須） | なし |
   | `databaseName` | D1 の名前。`wrangler.toml` の `database_name` と合わせる | `tenkyu-db` |
   | `primaryLocationHint` | D1 を置く地域の希望（ADR 0017：アジア太平洋） | `apac` |
   | `workerName` | Worker のスクリプト名（`wrangler.toml` の `name` と合わせる） | `tenkyu` |
   | `loginRateLimitNamespaceId` | ログインのレート制限の namespace（`wrangler.toml` の `namespace_id` と合わせる） | `1001` |
   | `principalsBackend` | 主体の台帳の実装（`d1` または `mizucho`）。vars は Pulumi を正とし、`wrangler.toml` の `[env.staging]` には書かない | `d1` |
   | `firebaseEnabled` | Firebase ログインの有効/無効（ADR 0008・#268 により本番は `"false"`） | `"false"` |
   | `mailer` | メール送信の実装（`resend` または `memory`） | `resend` |
   | `mailFrom` | 確認コードメールの差出人 | なし |
   | `ledgerServiceName` | Mizucho Worker への Service Binding 名（`LEDGER`、Bunko の場合は `web`） | なし |
   | `ledgerEntrypoint` | Mizucho Worker 側の名前付きエントリポイント（Bunko の場合は `MizuchoLedger`） | なし |
   | `identityRegisterAllowedServices` | `POST /identities/register` を許すサービス識別子（カンマ区切り、例：`bunko`） | なし |
   | `compatibilityFlags` | Worker の互換フラグ（ML-DSA-87 署名鍵の読み込みに必須） | `["webcrypto_modern_algorithms"]` |
   | `observabilityEnabled` | Workers の observability を有効にするか（`monitoring.ts` の通知の前提） | `true` |

   > **Workers の observability について**：`infra/cloudflare/monitoring.ts` のエラー監視通知（`workers_observability_alert`）は Workers の observability を前提とするため、Pulumi（`observability: { enabled: true }`）と `wrangler.toml`（`[observability] enabled = true`）の双方で既定で有効にしています。

5. 秘密の値を暗号化して設定する（下の「秘密の値」の手順に従い `pulumi config set --secret ... --stack <スタック名>` で入れる）
6. リポジトリの根に戻り（`cd ../..`）、管理画面と Worker 本体をビルドする：まず `pnpm install --frozen-lockfile` で依存を入れ、`pnpm run build` で管理画面（`admin-ui/dist`）を作り、次に Pulumi の更新で本体コードが仮コードで上書きされないようバンドルを作る（テスト環境：`npx wrangler deploy --env staging --dry-run --outdir dist/worker`、本番：`npx wrangler deploy --dry-run --outdir dist/worker`。初回のプレビューのみ `allowPlaceholderWorker: true` でも可）
7. 差分を見る：リポジトリの根で `just infra-preview cloudflare <スタック名>`（例：`just infra-preview cloudflare staging`）。`D1Database` と `WorkersScript` などの差分が出ることを確かめる
8. 作る：`just infra-up cloudflare <スタック名>`。出力の `d1DatabaseId` を `wrangler.toml` の対応する `database_id`（テスト環境は `[[env.staging.d1_databases]]`、本番は既定の `[[d1_databases]]`）に手元で入れ、マイグレーションは wrangler で当てる。**`--env` を省くと本番の D1 に当たるので、テスト環境では必ず付ける**
   - テスト環境：`npx wrangler d1 migrations apply tenkyu-db-staging --env staging --remote`
   - 本番：`npx wrangler d1 migrations apply tenkyu-db --remote`
9. 通常のコード配備（`wrangler`）：リポジトリの根で `pnpm run build` を実行したあと、Pulumi で設定した `MAILER`・`MAIL_FROM`・秘密の値などを消さないよう **`--keep-vars`** を付けて配備する（D1 とレート制限は `wrangler.toml` の宣言で保たれる）
   - テスト環境：`npx wrangler deploy --env staging --keep-vars`
   - 本番：`npx wrangler deploy --keep-vars`
   - **`wrangler.toml` に書いた vars は `--keep-vars` でも上書きされる**：テスト環境は `[env.staging.vars]` を置かないので、Pulumi の値がそのまま残る。本番は既定の `[vars]`（`PRINCIPALS_BACKEND = "d1"`・`FIREBASE_ENABLED = "false"`。手元の開発とテストもこの値を読む）が配備のたびに入るので、本番の Pulumi の `principalsBackend`・`firebaseEnabled` は `wrangler.toml` と同じ値にする。本番で `mizucho` に切り替えるときは、`wrangler.toml` の `[vars]` も同じ PR で変える
   - **`LEDGER`（Service Binding）を使う場合の注意**：`--keep-vars` が残すのは環境変数（vars）と秘密の値だけで、`LEDGER` などの Service Binding は残らない。`ledgerServiceName` を設定している環境では、配備前に `wrangler.toml` の該当環境（本番は `[[services]]`、テスト環境は `[[env.staging.services]]`）へ `binding = "LEDGER"` と `service = "<ledgerServiceName と同じ接続先>"` を宣言しておく（配備後に復旧する方法では、配備から復旧までのあいだ `LEDGER` が失われ `mizucho` の台帳選択が失敗するため）。配備後は Cloudflare の設定の画面（Worker の「Bindings」）で `LEDGER` が `ledgerServiceName` の宛先で残っていることを確かめる
10. 呼ぶ側のサービス（`engawa`、`bunko` 等）では、出力された `workerScriptName`（既定 `tenkyu`）に対して Service Binding（例：`binding = "AUTH"`, `service = "tenkyu"`）を設定する

D1 には `protect` を付けています。消すときは `index.ts` の `protect` を外してから `pulumi destroy` します。`WorkersScript` は `keepAssets: true` と `keepBindings: ["assets"]` を指定し、Pulumi 更新時も `ASSETS` の配備を保持します。型の検査は `just infra-typecheck` です。

### 秘密の値

秘密の値は平文でリポジトリに置かず、Pulumi の `config set --secret`（暗号化してスタック設定に保存）または `wrangler secret put` で投入します。`infra/cloudflare/index.ts` は `config.getSecret(...)` から読み込み、Worker の `secret_text` バインディングとして設定します。

| Worker バインディング名 | Pulumi 設定キー | 中身・使い道 |
| --- | --- | --- |
| `EMAIL_HASH_KEY` | `emailHashKey` | メールアドレス・確認コードの HMAC-SHA-256 用鍵 |
| `PAIRWISE_KEY` | `pairwiseKey` | 外部連携向けペアワイズ `sub` 生成用の鍵 |
| `RESEND_API_KEY` | `resendApiKey` | Resend の API キー（送信専用） |
| `SIGNING_KEY_JWK` | `signingKeyJwk` | 署名の鍵（今の版の JWK） |
| `SIGNING_KEY_JWK_PREVIOUS` | `signingKeyJwkPrevious` | 前の版の鍵（鍵入れ替え時の検証用。任意） |

設定コマンドの例：

```sh
cd infra/cloudflare
# <スタック名> はテスト環境なら staging、本番なら production
pulumi config set --secret emailHashKey "<ランダムな鍵>" --stack <スタック名>
pulumi config set --secret pairwiseKey "<ランダムな鍵>" --stack <スタック名>
pulumi config set --secret resendApiKey "<Resend API キー>" --stack <スタック名>
```

#### 署名の鍵の版

署名の鍵は2つの秘密の値に置きます（`src/keys/secret-keystore.ts`）。方式は ML-DSA-87（RFC 9964：`kty: "AKP"`、`alg: "ML-DSA-87"`）のみを受け付けます。

| 秘密の値 | 中身 | 使い道 |
| --- | --- | --- |
| `SIGNING_KEY_JWK` | 今の版の秘密鍵（ML-DSA-87 の JWK。`kid` に版の名前を入れる） | 署名と検証 |
| `SIGNING_KEY_JWK_PREVIOUS` | 前の版の鍵（任意。ML-DSA-87 の秘密鍵でも公開鍵でもよい） | 検証だけ |

##### 鍵の作り方

開発シェル（`nix develop .#ts`）の Node.js（WebCrypto）で ML-DSA-87 の秘密鍵 JWK を作れます（`kid` は版の名前、例：`2026-12-v1`）。生成した JWK はファイルや履歴に残さず、そのまま秘密の値に入れます。

```sh
nix develop .#ts -c node -e '
const kid = process.argv[1];
const pair = await crypto.subtle.generateKey({ name: "ML-DSA-87" }, true, ["sign", "verify"]);
const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
process.stdout.write(JSON.stringify({ kty: jwk.kty, alg: jwk.alg, pub: jwk.pub, priv: jwk.priv, kid }) + "\n");
' "2026-12-v1"
```

##### 入れ方と入れ替えの手順（Pulumi 管理中）

`infra/cloudflare/index.ts` が `signingKeyJwk` と `signingKeyJwkPrevious` を Worker に反映するため、鍵の設定と入れ替えは Pulumi のスタック設定で行います（`wrangler secret put` だけで替えると、次の Pulumi 更新時に古い鍵に戻ります）。

初めて入れるとき：

```sh
cd infra/cloudflare
pulumi config set --secret signingKeyJwk '<作った ML-DSA-87 の秘密鍵 JWK>' --stack <スタック名>
just infra-up cloudflare <スタック名>
```

入れ替えるとき：

1. 上の手順で新しい鍵を作り、`kid` に新しい版の名前（例：`2026-12-v2`）を入れる
2. 今の鍵 A を `signingKeyJwkPrevious` に、新しい鍵 B を `signingKeyJwk` に入れて Pulumi を更新する：
   ```sh
   cd infra/cloudflare
   pulumi config set --secret signingKeyJwkPrevious "<今の鍵 A の JWK>" --stack <スタック名>
   pulumi config set --secret signingKeyJwk "<新しい鍵 B の JWK>" --stack <スタック名>
   just infra-up cloudflare <スタック名>
   ```
   ここから署名は新しい版 B になり、前の版 A で署名したものも検証できる
3. 前の版 A で署名したものの期限がすべて切れたら、`signingKeyJwkPrevious` を消して Pulumi を再度更新する：
   ```sh
   cd infra/cloudflare
   pulumi config rm signingKeyJwkPrevious --stack <スタック名>
   just infra-up cloudflare <スタック名>
   ```

2つの値の `kid` が同じ場合や、P-256 など ML-DSA-87 以外の鍵を入れた場合、Worker は起動の時に失敗します。

#### メールの送信（Resend）

確認コードのメールは Resend で送ります（`src/mail/`）。送信の中身は設定 `MAILER` で選びます。

| 設定 | 種類 | 中身 |
| --- | --- | --- |
| `MAILER` | vars | `resend`（本番）か `memory`（手元とテスト。送らずに残すだけ）。ほかの値や空だと、メールを送るときに例外で止まる |
| `RESEND_API_KEY` | 秘密の値 | Resend の API キー。送信だけの権限（Sending access）で、送信元のドメインに絞って作る |
| `MAIL_FROM` | vars | 差出人（例：`Tenkyu <no-reply@auth.example.org>`）。Resend で確かめ済みのドメインのアドレスにする |

手順：

1. Resend で送信元のドメインを足し、表示された DNS のレコード（SPF の TXT、DKIM の TXT、戻りの MX）を、そのドメインの DNS に足す。Resend の画面でドメインが確かめ済みになるまで待つ
2. DMARC の TXT（`_dmarc.<ドメイン>`、まず `p=none`）を足す。届かないメールの報告を見てから強める
3. Resend で API キーを作る。権限は「Sending access」、ドメインは 1. のものに絞る。キーは画面に一度しか出ないので、そのまま次の手順で入れる（手元のファイルやチャットに貼らない）
4. Worker に秘密の値を入れる：`wrangler secret put RESEND_API_KEY`
5. `MAILER = "resend"` と `MAIL_FROM` を配備先の vars に入れる（配備先ごとの値なので、Pulumi の Worker の設定で入れる。今-6c）
6. テスト環境でログインのコードを1通送り、届くこと、`auth_events` に `code_send` の `success` が残ることを確かめる

キーの入れ替えは [runbook/rotate-secrets.md](runbook/rotate-secrets.md) の手順に従います。

### 配備

- 本番設定（`wrangler.toml`）では `FIREBASE_ENABLED = "false"` とし、Firebase でのログインはリリースの時点で停止します（ADR 0008・#268）。

### 運営者を足す・外す

管理用の口や運用者向けのエンドポイントは、Cloudflare Access によって保護されています。
アクセスを許可する運営者の出入り（追加・削除）は、Pulumi を通じて行います。

#### 方針
- **リポジトリへの非記載**: 運営者の個別情報（メールアドレスなど）は、Git リポジトリのソースコードや設定ファイル（`Pulumi.yaml` など）に直接コミットしません。
- **スタック設定の利用**: 運営者のリストは環境依存の値として扱い、Pulumi のスタック設定（`pulumi config`）に保持します。

#### 手順の流れ
1. **スタック設定の更新**:
   対象スタックを選択し、運営者リストの設定値を変更します。
   ```sh
   pulumi stack select <対象スタック名>
   pulumi config set <キー名> '<更新後の運営者設定>'
   ```
2. **変更内容の確認**:
   `pulumi preview` を実行し、Cloudflare Access のポリシーに対する差分が想定通り（対象の運営者のみ追加・削除されているか）を確認します。
   ```sh
   pulumi preview
   ```
3. **設定の反映**:
   `pulumi up` を実行して Cloudflare Access ポリシーを更新します。
   ```sh
   pulumi up
   ```

> **注意**: 実在する個人のメールアドレスや名前をコードやドキュメントに直接記録しないでください。

### 戻し方
