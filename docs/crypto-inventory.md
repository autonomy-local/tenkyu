# 暗号の利用箇所の一覧

Tenkyu が使っている暗号（公開鍵暗号・共通鍵暗号・ハッシュ・乱数）の棚卸し。方式を替えるときやレビューのときに全体を見渡すための正本。

- 方針の決定：[ADR 0008. 耐量子計算機暗号への移行](decisions/0008-%E8%80%90%E9%87%8F%E5%AD%90%E8%A8%88%E7%AE%97%E6%A9%9F%E6%9A%97%E5%8F%B7%E3%81%B8%E3%81%AE%E7%A7%BB%E8%A1%8C.md)
- 暗号の実装基盤：[ADR 0007](decisions/0007-%E8%A8%80%E8%AA%9E%E3%83%BB%E3%83%A9%E3%83%B3%E3%82%BF%E3%82%A4%E3%83%A0%E3%81%A8%E3%83%86%E3%82%B9%E3%83%88%E3%81%AE%E6%96%B9%E9%87%9D.md)（Web Crypto API を使う）

## 公開鍵暗号

#260 / ADR 0008 で洗い出した 7 箇所。

| 箇所 | ファイル | 方式 | 製品と版 | 持ち主 | 自前で変えられるか | 量子計算機の影響 | 長く守る必要があるか | 扱い |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 署名の鍵 KeyStore | `src/keys/keystore.ts`<br>`src/keys/secret-keystore.ts` | ES256（ECDSA P-256、SHA-256） | Web Crypto API（Cloudflare Workers） | Tenkyu | 変えられる | 署名（署名の偽造） | いいえ（現状は呼び出し側がなく外部へ出さない） | PQC に移す（#263 で ML-DSA-87 に置き換え予定） |
| パスキーの検証 | なし（#272 で取り除き済み） | なし（取り除き前は WebAuthn / COSE） | なし（取り除き前は `@simplewebauthn/server` 14.1.0） | Tenkyu（受け入れ方式の指定）／利用者の端末（鍵生成） | 受け入れる方式のみ指定できた | 署名（公開鍵からのなりすまし） | — | 止めた（#272 でコード・依存を取り除き済み） |
| Firebase の ID トークン検証 | `src/verifiers/firebase/verify.ts`<br>`src/verifiers/firebase/keys.ts` | RS256（RSA-2048、Google の公開鍵） | `jose` 6.2.18 + Web Crypto API（Cloudflare Workers） | 相手先（Google / Firebase） | 変えられない（Google が決める） | 署名（トークンの偽造） | いいえ（短い有効期限の ID トークン検証のみ） | 止めた／リリースの時点で止める（#268 で取り除く予定） |
| Cloudflare Access の JWT 検証 | `src/admin/access.ts`<br>`src/admin/ui.ts` | RS256（Cloudflare の公開鍵） | `jose` 6.2.18 + Web Crypto API（Cloudflare Workers） | 相手先（Cloudflare） | 変えられない（Cloudflare が決める） | 署名（管理の口 `/admin/*` の検証が偽れる） | いいえ（短い有効期限の JWT 検証のみ） | 受け入れる残る危険（2027 年 4〜6 月予定の PQC JWT 後に受け入れ方式を替える） |
| 利用者との TLS | なし（Cloudflare の端で終端） | 現状は TLS 1.2/1.3 および端末対応に応じた鍵共有（ハイブリッド `X25519MLKEM768` または古典方式）、証明書署名は ECDSA か RSA。#265 実施後は TLS 1.3 とハイブリッド鍵共有のみを許可予定 | Cloudflare | 相手先（Cloudflare と利用者の端末） | 鍵共有の下限は設定・規則で検討（#265）、証明書署名は変えられない | 機密性（鍵共有）と署名（証明書） | 機密性ははい（HNDL 対策で非対応端末を断る方針、#265）／証明書署名はいいえ | 現状は PQC 非対応端末・古典鍵共有の接続に記録後解読の残る危険あり（#265 で断る方針・手段がなければ残る危険として管理）。証明書署名は受け入れる残る危険（2027 年初め予定の PQC 証明書を待つ） |
| 外向きの通信（Workers からの通信） | `src/mail/resend.ts`<br>`src/principals/mizucho.ts`<br>`src/verifiers/firebase/keys.ts`<br>`src/admin/access.ts` | HTTPS / TLS（相手先の対応に依存） | Cloudflare Workers `fetch`（Cloudflare） | 相手先（Resend、Mizucho、Google、Cloudflare） | 変えられない（相手先と Cloudflare に依存） | 機密性（宛先・確認コード等の送信を含む） | はい（送信内容の機密性） | 受け入れる残る危険（相手先の TLS 対応と Cloudflare の移行〈2027 年末予定〉に依存） |
| Cloudflare の内部の通信（D1 など） | なし（Cloudflare 基盤内部） | Cloudflare 内部の暗号化（Cloudflare 側で移行中） | Cloudflare | 相手先（Cloudflare） | 変えられない | 機密性（Cloudflare 内部での盗み見） | はい（D1 との通信内容） | 受け入れる残る危険（2027 年末予定の全製品・内部基盤の移行を待つ） |

## 共通鍵暗号・ハッシュ・乱数

公開鍵暗号ではないため、鍵長・出力長が足りていれば量子計算機の影響は小さい（Grover による探索の高速化に対しても 256 ビットで十分な安全性を保つ）。

| 箇所 | ファイル | 方式 | 製品と版 | 持ち主 | 自前で変えられるか | 量子計算機の影響 | 長く守る必要があるか | 扱い |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| セッション ID の生成 | `src/sessions/token.ts` | CSPRNG（乱数 32 バイト / 256 ビット、base64url） | Web Crypto API（`crypto.getRandomValues`） | Tenkyu | 変えられる | なし（乱数） | いいえ（セッション有効期限内のみ） | そのまま維持 |
| セッション ID の保存用ハッシュ | `src/sessions/token.ts`<br>`src/sessions/store.ts` | SHA-384（16進文字列）。#330 で SHA-256 から替えた。替える前の行（SHA-256）も期限まで引き当てる | Web Crypto API（`crypto.subtle.digest`） | Tenkyu | 変えられる | 原像計算の高速化（SHA-384 で十分） | いいえ（セッション有効期限内のみ） | CRYPTREC 表２に合わせ SHA-384。SHA-256 の引き当ては、`id` が 64 文字で失効しておらず期限内の行がなくなったら取り除く（既定の期限なら、デプロイから 7 日後） |
| 回復コードの保存用ハッシュ | `src/recovery/index.ts` | SHA-384（16進文字列。乱数のコード 20 文字・100 ビット）。#330 で SHA-256 から替えた。替える前のコード（SHA-256）も期限まで引き当てる | Web Crypto API（`crypto.subtle.digest`） | Tenkyu | 変えられる | 原像計算の高速化（SHA-384 で十分） | いいえ（回復コードの有効期限内のみ） | CRYPTREC 表２に合わせ SHA-384。SHA-256 の引き当ては、`code_hash` が 64 文字で未使用・期限内の行がなくなったら取り除く（期限は発行時に変えられるので、一律の時間では取り除かない） |
| ペアワイズ `sub` | `src/pairwise/index.ts` | HMAC-SHA-256（`PAIRWISE_KEY`、base64url） | Web Crypto API（`crypto.subtle`） | Tenkyu | 変えられる | ほぼ受けない（共通鍵・ハッシュ 256 ビット） | はい（主体の識別子として継続利用。鍵を漏らさない） | そのまま維持 |
| 確認コードの生成 | `src/verifiers/email-code/code.ts` | CSPRNG（偏りのない 6 桁の数字、棄却サンプリング） | Web Crypto API（`crypto.getRandomValues`） | Tenkyu | 変えられる | なし（乱数） | いいえ（短時間のワンタイムコード） | そのまま維持 |
| 確認コードの保存用ハッシュ | `src/verifiers/email-code/code.ts`<br>`src/verifiers/email-code/issue.ts`<br>`src/verifiers/email-code/verify.ts` | HMAC-SHA-256（`EMAIL_HASH_KEY`、16進文字列） | Web Crypto API（`crypto.subtle`） | Tenkyu | 変えられる | ほぼ受けない（鍵付きハッシュ 256 ビット） | いいえ（短時間のワンタイムコード） | そのまま維持 |
| メールアドレスのハッシュ | `src/verifiers/email-code/code.ts`<br>`src/verifiers/email-code/issue.ts`<br>`src/verifiers/email-code/principal.ts`<br>`src/verifiers/email-code/verify.ts`<br>`src/admin/principals.ts`<br>`src/identities/register.ts` | HMAC-SHA-256（`EMAIL_HASH_KEY`、正規化済みメールアドレスの鍵付きハッシュ） | Web Crypto API（`crypto.subtle`） | Tenkyu | 変えられる | ほぼ受けない（鍵付きハッシュ 256 ビット） | はい（D1 の `identities` 等に保持する識別子。鍵を漏らさない） | そのまま維持 |
| ログイン途中情報の ID 生成 | `src/pending-logins/index.ts` | CSPRNG（乱数 32 バイト / 256 ビット、base64url） | Web Crypto API（`crypto.getRandomValues`） | Tenkyu | 変えられる | なし（乱数） | いいえ（コード有効期限内の途中情報のみ） | そのまま維持 |
| CSRF トークン | `src/ui/csrf.ts` | CSPRNG（乱数 32 バイト / 256 ビット、base64url） | Web Crypto API（`crypto.getRandomValues`） | Tenkyu | 変えられる | なし（乱数） | いいえ（フォーム送信時のみ） | そのまま維持 |

## Cloudflare に依存する残る危険と移行予定

Cloudflare に依存する箇所（TLS 証明書の署名、Cloudflare Access の JWT、Cloudflare の内部の通信、および相手先に依存する外向きの通信）は、ADR 0008 の「受け入れる残る危険」として管理し、Tenkyu の側では対応しない。

Cloudflare は **Project Quantum Leap**（2026-12-03 公表）により、2027 年末までに全製品と内部基盤を PQC へ移行する予定を示している。

| 対象 | Cloudflare の予定 | Tenkyu 側の見直し |
| --- | --- | --- |
| PQC 証明書（Merkle Tree Certificates） | 2027 年初め | 発行されたら #265 の手順で切り替えを確かめる |
| PQC の JWT（Cloudflare Access を含む） | 2027 年 4〜6 月 | 対応したら `src/admin/access.ts` の受け入れる方式を替える |
| 全製品と内部の基盤（D1 など） | 2027 年末 | 2027 年末を過ぎても未対応の箇所があれば、受け入れを見直す |
