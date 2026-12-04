#!/usr/bin/env python3
"""PR が review-gate を迂回してマージされたときに、ラベルとコメントを残す。

  bypass.py --pr <番号>   GitHub から状態を読み、review-gate が success でなければ記録する
"""
from __future__ import annotations

import argparse
from datetime import datetime
import os
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import github as gh  # noqa: E402

MARK = "<!-- review-bypass -->"
LABEL = "review:bypassed"
BOT_LOGIN = "github-actions[bot]"


def _parse_ts(ts: str) -> datetime:
    """ISO 8601 形式の日時文字列をパースする。"""
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


def statuses_at_merge(statuses: list[dict], merged_at: str | None) -> list[dict]:
    """マージ時刻より後に作成されたステータスを除外する。"""
    if not merged_at:
        return statuses
    merged_dt = _parse_ts(merged_at)
    return [
        s for s in statuses
        if not s.get("created_at") or _parse_ts(s["created_at"]) <= merged_dt
    ]


def review_gate_state(statuses: list[dict]) -> str | None:
    """コミットステータスの一覧から `review-gate` の state を返す。無ければ None。"""
    for s in statuses:
        if s.get("context") == "review-gate":
            return s.get("state")
    return None


def is_bypassed(statuses: list[dict]) -> tuple[bool, str]:
    """review-gate が success 以外でマージされたか（迂回したか）と状態文字列を返す。"""
    state = review_gate_state(statuses)
    if state == "success":
        return False, "success"
    return True, state or "なし"


def render_comment(repo: str, merged_by: str, state: str) -> str:
    """迂回を記録する PR コメントの本文を返す。"""
    return "\n".join([
        MARK,
        "⚠️ **review-gate を迂回してマージされました**",
        "",
        f"- マージした人：@{merged_by}",
        f"- マージ時の review-gate：`{state}`",
        f"- 振り返り：判定が実情に合っていたか、[docs/review.md](https://github.com/{repo}/blob/main/docs/review.md#校正) に沿って後から見直します。",
    ])


def record_bypass(repo: str, number: int) -> bool:
    """PR を確認し、review-gate を迂回してマージされていればラベルとコメントを付ける。"""
    pr = gh.get(f"/repos/{repo}/pulls/{number}")
    if not pr.get("merged"):
        print(f"PR #{number} はマージされていないためスキップします")
        return False

    head = pr["head"]["sha"]
    statuses = gh.paged(f"/repos/{repo}/commits/{head}/statuses")
    bypassed, state = is_bypassed(statuses_at_merge(statuses, pr.get("merged_at")))
    if not bypassed:
        print(f"PR #{number}：review-gate は success のため迂回なし")
        return False

    have_labels = {l["name"] for l in pr.get("labels", [])}
    if LABEL not in have_labels:
        gh.post(f"/repos/{repo}/issues/{number}/labels", {"labels": [LABEL]})

    merged_by = (pr.get("merged_by") or {}).get("login") or "unknown"
    comments = gh.paged(f"/repos/{repo}/issues/{number}/comments")
    if not any(
        MARK in (c.get("body") or "") and (c.get("user") or {}).get("login") == BOT_LOGIN
        for c in comments
    ):
        gh.post(f"/repos/{repo}/issues/{number}/comments", {"body": render_comment(repo, merged_by, state)})

    print(f"PR #{number}：review-gate 迂回を記録（merged_by={merged_by}, state={state}）")
    return True


def main() -> None:
    """CLI エントリーポイント。"""
    ap = argparse.ArgumentParser()
    ap.add_argument("--pr", type=int, required=True)
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"))
    a = ap.parse_args()
    record_bypass(a.repo, a.pr)


if __name__ == "__main__":
    main()
