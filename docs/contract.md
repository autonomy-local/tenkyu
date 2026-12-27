# Service Binding インターフェース仕様（約束）

Tenkyu（Account基盤）と各サービス（engawa、Bunko 等）が Cloudflare Workers の Service Binding 経由でやり取りするための口の形と返り値の仕様です。

実装に先立ち、サービス側と Tenkyu 側の開発を並行して進められるよう、通信の約束を定義します。

---

## 1. 要求と返り値

各サービスは、Service Binding を通じて以下の口を呼び出します。

1. セッションの検証
2. ログアウト
3. `/auth/*` の転送の扱い
4. 認証手段（identity）の登録
5. メールアドレスからの主体の照会

### 1.1. セッションの検証

クライアントから送られたセッショントークンが有効であるかを Tenkyu に問い合わせます。

#### 要求（Request）

| 項目名 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `token` | `string` | 必須 | クライアントから提示されたセッショントークン（平文） |
| `service` | `string` | 必須 | 問い合わせ元のサービス識別子（例: `'engawa'`, `'bunko'`） |

#### 返り値（Response）

検証に成功した場合（有効なセッション）、以下の項目を返します。
**連絡先情報（メールアドレス等）は返り値に含めません。**（`name` は連絡先情報には含めません。）

| 項目名 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `valid` | `boolean` | 必須 | セッションが有効であるか（成功時は `true`） |
| `sub` | `string` | 必須 | 主体の ID（Mizucho の `principals.id`、OIDC の `sub` クレーム） |
| `name` | `string` | 任意 | 利用者が設定した表示名（OIDC の `name` クレーム）。未設定の場合は項目ごと省く |
| `service` | `string` | 必須 | セッションが紐づくサービス識別子 |
| `amr` | `string` | 必須 | 認証の手段（例: `'email_code'`, `'firebase'`） |
| `assurance` | `'email' \| 'in_person'` | 必須 | 認証の段階（強さ）。`amr`（手段）とは分ける。メールの6桁のコード等の低い段階は `'email'`、担当者が対面で本人を確かめた端末の高い段階は `'in_person'` |
| `auth_time` | `number` | 必須 | 本人確認（認証）が成功した時刻（UNIX エポック秒） |
| `expires_at` | `number` | 必須 | セッションの絶対有効期限（UNIX エポック秒） |
| `version` | `number` | 必須 | 応答フォーマットの版（現在は `1`） |

※ 検証に失敗した場合は、`valid: false` と後述の「失敗の種類」を含むエラー情報が返されます。

---

### 1.2. ログアウト

明示的なログアウト時に、サーバー側のセッションを失効させます。

#### 要求（Request）

| 項目名 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `token` | `string` | 必須 | 失効させるセッショントークン（平文） |
| `service` | `string` | 必須 | ログアウトを要求するサービス識別子 |

#### 返り値（Response）

| 項目名 | 型 | 説明 |
| --- | --- | --- |
| `revoked` | `boolean` | セッションが正常に失効処理されたか（`true`） |
| `version` | `number` | 応答フォーマットの版（現在は `1`） |

---

### 1.3. `/auth/*` の転送の扱い

各サービスが受け取った認証画面・認証フローへのアクセス（例: ログイン画面の表示、確認コードの送信・照合等）を Tenkyu に委任（プロキシ転送）するための口です。

#### 転送の仕組み

- 各サービス（engawa、Bunko）の Worker は、`/auth/*` への HTTP リクエスト（GET, POST 等）を受け取った場合、リクエストをそのまま Service Binding 経由で Tenkyu に転送（Fetch）します。
- Tenkyu は認証フローの画面（HTML）や処理結果を直接返し、必要に応じて各サービスのドメインに対するクッキー（Set-Cookie ヘッダー）を発行します。

#### 要求（Request）

| 項目名 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `request` | `Request` | 必須 | クライアントからサービス Worker に届いたオリジナルの HTTP リクエスト |
| `service` | `string` | 必須 | 要求元サービス識別子（HTTP ヘッダー `X-Tenkyu-Service` 等で付与） |

#### 返り値（Response）

| 項目名 | 型 | 説明 |
| --- | --- | --- |
| `response` | `Response` | Tenkyu が生成した HTTP レスポンス（HTML、リダイレクト、Set-Cookie、または JSON） |

---

### 1.4. 認証手段（identity）の登録

他のサービスが Mizucho で作成した主体（`principalId`）に対して、事前にメールアドレスの認証手段（`provider = 'email_code'`）を結び付けます（`POST /identities/register`）。
登録を許可するサービス識別子は Tenkyu 側の設定（`IDENTITY_REGISTER_ALLOWED_SERVICES`）で限定し、未設定の場合はすべての要求を拒みます。

#### 要求（Request）

| 項目名 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `email` | `string` | 必須 | 結び付けるメールアドレス（Tenkyu 内で正規化・ハッシュ化して保持） |
| `principalId` | `string` | 必須 | 結び付ける主体の ID（Mizucho の `principals.id`） |
| `service` | `string` | 必須 | 登録を要求するサービス識別子（許可リストに含まれる値のみ受付） |

#### 返り値（Response）

成功時（HTTP 200）：

| 項目名 | 型 | 説明 |
| --- | --- | --- |
| `ok` | `boolean` | 成功時は `true` |
| `principalId` | `string` | 結び付けた主体の ID |
| `created` | `boolean` | 新しく登録した場合は `true`。同じ `principalId` に既に有効な結び付けがあり冪等に返した場合は `false` |
| `version` | `number` | 応答フォーマットの版（現在は `1`） |

失敗時：

| 項目名 | 型 | 説明 |
| --- | --- | --- |
| `ok` | `boolean` | 失敗時は `false` |
| `reason` | `string` | 失敗の種類（下の表） |
| `version` | `number` | 応答フォーマットの版（現在は `1`） |

| 失敗の種類（`reason`） | HTTP ステータス | 意味 |
| --- | --- | --- |
| `invalid_request` | `400` | 必須項目が欠けている、またはメールアドレスの形式が不正 |
| `forbidden` | `403` | 登録を許可されていないサービスからの要求 |
| `already_linked` | `409` | 同じメールアドレスが別の `principalId` に既に結び付いている |
| `identity_disabled` | `409` | 同じメールアドレスの認証手段が無効化されている |

---

### 1.5. メールアドレスからの主体の照会

メールアドレスから、`provider = 'email_code'` の有効な結び付けのある主体の ID を引きます（`POST /identities/lookup`）。運営者が、メールアドレスで人を指定するときに使います。
許可するサービス識別子は、1.4 と同じ設定（`IDENTITY_REGISTER_ALLOWED_SERVICES`）で限定し、未設定の場合はすべての要求を拒みます。

主体は他のサービスの利用者かもしれません。呼ぶ側は、自分のサービスの利用者でない主体が当たったことを画面に出さないでください。

#### 要求（Request）

| 項目名 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `email` | `string` | 必須 | 照会するメールアドレス（1.4 と同じ正規化・ハッシュで突き合わせ、保存しない） |
| `service` | `string` | 必須 | 問い合わせ元のサービス識別子（許可リストに含まれる値のみ受付） |

#### 返り値（Response）

| 項目名 | 型 | 説明 |
| --- | --- | --- |
| `ok` | `boolean` | 成功時は `true`、失敗時は `false` |
| `principalId` | `string \| null` | 成功時のみ。主体の ID。結び付けが無い場合と無効化済みの場合は、区別せず `null` |
| `reason` | `string` | 失敗時のみ。`invalid_request`（400）か `forbidden`（403） |
| `version` | `number` | 応答フォーマットの版（現在は `1`） |

---

## 2. 失敗の種類

セッションの検証が失敗した場合、その原因を特定できるよう以下の5種類のいずれかを返します。

| 失敗の種類（識別子） | 判定の理由・意味 |
| --- | --- |
| `expired`（期限切れ） | セッションの絶対有効期限（`expires_at`）を過ぎている。 |
| `revoked`（失効） | 明示的なログアウト等によってセッションが無効化（`revoked_at` が設定）されている。 |
| `limit_exceeded`（上限で切られた） | 同一主体における同時セッション数の上限を超えたため、古いセッションが切断された。 |
| `idle_timeout`（無操作で切れた） | 最終操作時刻（`last_active_at`）から規定の無操作時間が経過した。 |
| `unknown`（不明） | トークンが存在しない、フォーマット不正、または内部障害等で判定できない。 |

検証失敗時の応答フォーマット例：

```json
{
  "valid": false,
  "reason": "expired",
  "version": 1
}
```

---

## 3. 覚えておいてよい時間（キャッシュ・TTL）

### 目的

単一障害点への対策として、Tenkyu の一時的な停止や瞬断時にもログイン済み利用者の操作を止めないため、呼び出し元の各サービス（engawa, Bunko）側でセッション検証の結果を短い時間キャッシュ（保持）することを許容します。

### キャッシュ時間（案）

| 項目 | 秒数（案） | 理由・備考 |
| --- | --- | --- |
| **検証結果を覚えておいてよい時間（TTL）** | **60秒** | 頻繁な Service Binding 呼び出しを削減しつつ、ログアウトや失効の反映遅延を1分以内に抑えるため。 |

※ この秒数は設計上の提案です。最終的な秒数は Pull Request のレビューにおいて決定します。

---

## 4. 後方互換の決まり

サービスと Tenkyu が独立して配備できるよう、口（インターフェース）の変更には以下の後方互換ルールを適用します。

1. **項目の追加は許可する**
   要求や返り値に新しい項目を任意項目（Optional）として追加することは、互換性を損なわないため版（`version`）を上げずに行うことができます。呼び出し側は未知の項目を無視する必要があります。
2. **項目の削除・意味の変更は版（version）を上げる**
   既存の項目を削除する場合、必須化する場合、または既存の型の意味や挙動を変更する場合は破壊的変更とし、返り値の `version` をインクリメント（例: `1` → `2`）します。
3. **配備の順序**
   常に Tenkyu（呼び出される側）を先にデプロイし、新旧両方の版に対応した後に各サービス（呼ぶ側）をデプロイします。

---

## 5. 呼ぶ側の実装の手本（転送と覚えておく処理）

各サービス（engawa、Bunko 等）の Worker が Tenkyu を呼び出す際の、最小の手本を示します。実際にテストで動かしている手本は [test/fixtures/service/index.js](../test/fixtures/service/index.js) にあります。

### 5.1. `/auth/*` の転送

ログイン画面や認証フローのリクエストは、元のリクエストをそのまま Service Binding（`env.TENKYU`）へ転送します。

- 利用者が付けた `X-Tenkyu-Service` ヘッダーは信用せず、自サービスの識別子で必ず上書きします。
- `redirect: "manual"` を指定し、Tenkyu が返すリダイレクトや `Set-Cookie` ヘッダーをそのまま利用者に返します。

```js
const SERVICE = "engawa"; // 自サービスの識別子
const SERVICE_HEADER = "X-Tenkyu-Service";

if (url.pathname.startsWith("/auth/")) {
  const headers = new Headers(request.headers);
  headers.set(SERVICE_HEADER, SERVICE);
  return env.TENKYU.fetch(
    new Request(request, { headers, redirect: "manual" }),
  );
}
```

### 5.2. 検証の結果を覚えておく処理

ログイン済み利用者の操作ごとに毎回 Tenkyu を呼ばず、かつ Tenkyu の一時停止・瞬断でも操作を止めないため、有効な検証結果だけを短い時間（案：60秒）覚えておきます。

- クッキー（`__Host-tenkyu_session`）がなければ、Tenkyu を呼ばずに `401` で断ります。
- キャッシュの有効期限は「覚えてから TTL 秒後」と「セッションの絶対有効期限（`expires_at`）」の**早いほう**にします。
- `valid: true` の結果だけを覚えます。`valid: false` の結果や、Tenkyu が応えない（通信エラーや 5xx 応答）ときの失敗は覚えません。
- 覚えておいた時間の内は、Tenkyu が止まっていても覚えた結果で操作を通します。覚えておいた時間を過ぎたあと Tenkyu が応えないときは、安全のため操作を断ります。

```js
const SESSION_COOKIE_NAME = "__Host-tenkyu_session";
const VERIFY_RESULT_CACHE_TTL_SECONDS = 60;
const verifyCache = new Map();

const verifyWithCache = async (env, token) => {
  const now = Date.now();
  const cached = verifyCache.get(token);
  if (cached && now < cached.until) return cached.result;
  verifyCache.delete(token);

  let response;
  try {
    response = await env.TENKYU.fetch(
      "https://tenkyu.internal/sessions/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, service: SERVICE }),
      },
    );
  } catch {
    return { valid: false, reason: "unknown" };
  }
  if (!response.ok) {
    return { valid: false, reason: "unknown" };
  }

  const result = await response.json();
  if (result.valid === true) {
    const until = Math.min(
      now + VERIFY_RESULT_CACHE_TTL_SECONDS * 1000,
      result.expires_at * 1000,
    );
    verifyCache.set(token, { result, until });
  }
  return result;
};
```
