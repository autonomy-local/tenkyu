# 0010. コードオーナーによる review-gate 迂回

- 日付: 2026-12-04
- 状態: 提案
- 関連: Issue #230

## 背景

`main` のルールセット（`.github/settings/ruleset-main.json`）は `bypass_actors: []` であり、リポジトリの管理者（CODEOWNER）であってもルールを迂回してマージできなかった（#224）。
一人で回している運用では、CODEOWNER が変更内容を確かめたうえで、関門の判定の方が実情に合っていないと判断する場面（判定の誤り、bot の不調、行コメントの付け直しの手間など）がある。

一方、CI のテスト・型・lint（`check`）やレビューのスレッドの解決、履歴の保護までまとめて迂回できるようにすると、`main` の品質や安全性が損なわれるおそれがある。

## 決めたこと

`main` のルールセットを 2 つに分け、`review-gate` のみを管理者（CODEOWNER）が PR マージ時に迂回できるようにする（案B）。迂回してマージされた PR は自動で記録し、後から校正で見直す。

| 項目 | 内容 |
| --- | --- |
| 迂回できないルールセット | `.github/settings/ruleset-main.json`（`check`、履歴 `non_fast_forward`・`required_linear_history`、削除禁止、`pull_request` の squash 制限とスレッド解決） |
| 迂回できるルールセット | `.github/settings/ruleset-main-review-gate.json`（`review-gate` のみ。`bypass_actors` に `RepositoryRole` の admin `actor_id: 5`、`bypass_mode: "pull_request"`） |
| 迂回の記録 | マージ時に `review-gate` が `success` でなければ、`review-bypass` ワークフローが自動で `review:bypassed` ラベルと誰がマージしたかのコメントを PR に残す |
| 校正・運用 | `docs/review.md` の「校正」に `review:bypassed` の PR を後から見直す手順を置く。エージェント（Claude・Jules など）は迂回しない（`AGENTS.md`） |

## 理由

- GitHub のルールセットを分けることで、`check` やスレッドの解決・履歴保護を一切緩めずに、`review-gate` だけをピンポイントで迂回できる。
- `bypass_mode: "pull_request"` にすることで、PR を経由しない直接の `push` は引き続き禁止される。
- `review:bypassed` ラベルとコメントが自動で付くため、後から `is:pr is:merged label:review:bypassed` で一覧でき、判定の校正（`risk.yml` や `scripts/review/` の改善）につなげられる。

## 検討した他の案

- **案A（単一ルールセットの `bypass_actors` に管理者を入れる）**：設定は最小だが、`check` やスレッドの解決・履歴保護までまとめて迂回可能になってしまい、誤操作でテストが落ちたままマージできるため採らなかった。
- **案C（`gate.py` に `review:override` ラベルや `/override` コメントの上書き判定を足す）**：理由を書かせられる利点はあるが、ラベル付与権限（triage）の検証や判定コードの複雑化を伴い、GitHub 標準のバイパス機構より保守コストが高いため採らなかった。
- **案D（仕組みは入れず、管理者が一時的にルールセットを無効化して戻す）**：戻し忘れによる `main` 保護の欠落リスクが高いため採らなかった。

## 覆す条件

- ルールセットを 2 つに分ける運用・管理の負担が問題になった場合、または `review:bypassed` が頻発して判定自体（`risk.yml` / `gate.py`）の抜本的な見直しが要る場合は見直す。
- 複数人での開発体制に移行し、CODEOWNER 本人による単独の迂回を禁止すべき段階になった場合は `bypass_actors` を外す。
