# テスト

`pnpm run test` で、Vitest と `@cloudflare/vitest-pool-workers` を使い、Workers の実行環境（workerd）の中でテストを回します。設定は [vitest.config.ts](../vitest.config.ts) です。

## 立つもの

| もの | 中身 | テストからの呼び方 |
| --- | --- | --- |
| Tenkyu の Worker | `wrangler.toml` の `main`（`src/index.ts`） | `SELF.fetch(...)`（`cloudflare:test`） |
| 手元の D1 | `wrangler.toml` の `DB`。テストの前に `migrations/` を当てる（`test/apply-migrations.ts`） | `env.DB` |
| 仮のサービスの Worker | `test/fixtures/service/index.js`。engawa や Bunko の代わり | `env.SERVICE.fetch(...)` |
| 仮の台帳の Worker | `test/fixtures/ledger/index.js`。Mizucho の代わり（docs/ledger-contract.md の3つの口） | `env.LEDGER.fetch(...)` |

## 結合テスト（Service Binding）

本番では、engawa や Bunko が Service Binding で Tenkyu を呼びます。同じ形を手元で作り、口の約束を毎回の PR で確かめます。

```
テスト ──env.SERVICE──▶ 仮のサービス ──env.TENKYU──▶ Tenkyu
```

- 仮のサービスは `vitest.config.ts` の `miniflare.workers` に置き、ビルドせずにそのまま読み込みます。TypeScript でなく JavaScript で書きます
- 仮のサービスの `TENKYU` は、テストの中の Tenkyu の名前 `vitest-pool-workers-runner-tenkyu` に結びます。この名前は `test.name`（`tenkyu`）から決まるので、`test.name` を変えたら合わせて直します
- 仮のサービスに口を足すときは、`test/fixtures/service/index.js` にパスを足し、`test/` にテストを置きます。例は `test/service-binding.test.ts`（`/healthz` を呼ぶ）
- 仮のサービスは、呼ぶ側の手本として `/auth/*` を Tenkyu にそのまま転送し（`X-Tenkyu-Service` を付ける）、`GET /me` でクッキーのセッションを検証して、有効な結果を約束の秒数（`VERIFY_RESULT_CACHE_TTL_SECONDS`）だけ覚えます。応答の `X-Fixture-Cache`（`hit`・`miss`）で、Tenkyu を呼んだかがわかります。例は `test/service-auth-forward.test.ts`
- 仮のサービスは src/ を import できないので、使う値（クッキーの名前など）を写して持ちます。`GET /__config` で、src/ の正本と同じかをテストで確かめます

## 仮の台帳

Tenkyu から台帳（本番は Mizucho）を Service Binding で呼ぶ形を、仮の台帳で作ります。

```
テスト（Tenkyu の中）──env.LEDGER──▶ 仮の台帳
```

- 口の HTTP の形（`POST /principals` など）は仮の台帳のものです。Mizucho の実際の形は、Mizucho の中身（今-9c）で合わせます
- 応えないふるまいは `POST /__control` で切り替えます（`normal`、`error`、`hang`、`reset`）。台帳の状態は全部のテストのファイルで共有するので、切り替えたテストは `afterEach` で `reset` に戻します。例は `test/fake-ledger.test.ts`

## よく使うコマンド

```sh
pnpm run test                              # 全部
pnpm exec vitest run test/service-binding.test.ts   # 1つのファイル
```
