"""段階の判定とレビューの関門を、GitHub なしで確かめる。

  python3 -m unittest discover -s scripts/review/tests
"""
import pathlib
import sys
import unittest
import urllib.error
from unittest import mock

HERE = pathlib.Path(__file__).resolve()
sys.path.insert(0, str(HERE.parents[1]))
ROOT = HERE.parents[3]

import bypass  # noqa: E402
import external_pr  # noqa: E402
import gate  # noqa: E402
import risk  # noqa: E402
from gate import LineComment, Review  # noqa: E402
from risk import FileChange as F  # noqa: E402

CONF = risk.load(ROOT / ".github/settings/risk.yml")
OWNERS = risk.parse_codeowners("* @alice\ndocs/ @bob\n")
ME, AI = "alice", "coderabbitai[bot]"


def tier(*files, body=""):
    return risk.classify(CONF, [f if isinstance(f, F) else F(f) for f in files], body).tier


class Classify(unittest.TestCase):
    def test_docs_only_is_light(self):
        self.assertEqual(tier("docs/guide.md", "README.md"), "light")

    def test_agents_md_is_critical(self):
        self.assertEqual(tier("AGENTS.md"), "critical")

    def test_adr_is_critical(self):
        self.assertEqual(tier("docs/decisions/0001-x.md"), "critical")

    def test_plain_code_is_standard(self):
        self.assertEqual(tier("src/app.ts"), "standard")

    def test_migration_is_critical(self):
        self.assertEqual(tier("src/app.ts", "db/migrations/001.sql"), "critical")

    def test_lockfile_raises_light_to_standard(self):
        self.assertEqual(tier("docs/a.md", "package-lock.json"), "standard")

    def test_removed_test_raises(self):
        self.assertEqual(tier(F("src/a.test.ts", status="removed", deletions=10)), "standard")
        self.assertEqual(tier("src/app.ts", F("src/a.test.ts", deletions=10, additions=1)), "critical")

    def test_large_change_raises(self):
        self.assertEqual(tier(F("src/app.ts", additions=900)), "critical")

    def test_large_change_ignores_lockfile_lines(self):
        # PR #172：1,407 行のうち 1,160 行が pnpm-lock.yaml。lockfile を除けば 247 行で、上げない
        files = [F("admin-ui/src/main.tsx", additions=247), F("pnpm-lock.yaml", additions=1160)]
        r = risk.classify(CONF, files)
        self.assertEqual(r.tier, "standard")
        self.assertFalse(any(x.startswith("差分が大きい") for x in r.reasons))

    def test_large_change_still_counts_non_lockfile_lines(self):
        files = [F("src/app.ts", additions=900), F("pnpm-lock.yaml", additions=1000)]
        r = risk.classify(CONF, files)
        self.assertEqual(r.tier, "critical")
        self.assertTrue(any("lockfile の 1000 行を除く" in x for x in r.reasons))

    def test_large_change_counts_rename_from_lockfile(self):
        # lockfile からのリネームは除かない（lockfile を装って行を隠せないように）
        f = F("src/app.ts", status="renamed", previous_filename="pnpm-lock.yaml", additions=900)
        self.assertEqual(tier(f), "critical")

    def test_large_change_without_exclude_counts_lockfile(self):
        conf = {**CONF, "signals": {**CONF["signals"], "large_change": {"bump": 1}}}
        files = [F("src/app.ts", additions=10), F("pnpm-lock.yaml", additions=1000)]
        self.assertEqual(risk.classify(conf, files).tier, "critical")

    def test_adr_impact_in_body(self):
        body = "## ADR への影響\n\n0014 を改訂する\n\n## 出典"
        self.assertEqual(tier("src/app.ts", body=body), "critical")
        self.assertEqual(tier("src/app.ts", body="## ADR への影響\n\n<!-- x -->\nなし\n"), "standard")

    def test_workflow_permissions_signal(self):
        f = F(".github/workflows/x.yml", patch="+permissions:\n+  contents: write")
        r = risk.classify(CONF, [f])
        self.assertEqual(r.tier, "critical")

    def test_rename_from_critical_stays_critical(self):
        f = F("docs/login.md", status="renamed", previous_filename="src/auth/login.ts")
        self.assertEqual(tier(f), "critical")

    def test_rename_from_lockfile_raises(self):
        f = F("docs/lock.md", status="renamed", previous_filename="package-lock.json")
        self.assertEqual(tier(f), "standard")

    def test_rename_from_test_with_fewer_lines_raises(self):
        f = F("docs/a.md", status="renamed", previous_filename="src/a.test.ts", deletions=5)
        self.assertEqual(tier(f), "standard")

    def test_rename_out_of_tests_raises(self):
        f = F("docs/a.md", status="renamed", previous_filename="src/a.test.ts")
        self.assertEqual(tier(f), "standard")

    def test_pr_template_is_critical(self):
        self.assertEqual(tier(".github/PULL_REQUEST_TEMPLATE.md"), "critical")

    def test_codeowners_last_match_wins(self):
        self.assertEqual(risk.owners_of(OWNERS, "docs/a.md"), ["bob"])
        self.assertEqual(risk.owners_of(OWNERS, "src/a.ts"), ["alice"])


def run(files, reviews=(), comments=(), commits=("c1",), commit_files=None, conf=CONF, escalated=False):
    res = risk.classify(conf, [F(f) for f in files])
    cf = commit_files or {commits[-1]: list(files)}
    return gate.evaluate(conf, res, head=commits[-1], commits=list(commits), commit_files=cf,
                         reviews=list(reviews), comments=list(comments), codeowners=OWNERS, toured={},
                         escalated=escalated)


class Gate(unittest.TestCase):
    def test_light_passes(self):
        self.assertTrue(run(["docs/a.md"])[0])

    def test_standard_needs_ai(self):
        self.assertFalse(run(["src/a.ts"])[0])
        self.assertTrue(run(["src/a.ts"], [Review(AI, True, "APPROVED", "", "c1")])[0])

    def test_standard_ai_on_old_commit_is_not_enough(self):
        self.assertFalse(run(["src/a.ts"], [Review(AI, True, "APPROVED", "", "c1")], commits=("c1", "c2"),
                             commit_files={"c1": ["src/a.ts"], "c2": ["src/a.ts"]})[0])

    def test_standard_summary_substitutes(self):
        self.assertTrue(run(["src/a.ts"], [Review(ME, False, "COMMENTED", "読んだ", "c1")])[0])

    def test_critical_needs_all(self):
        files = ["db/migrations/1.sql", "src/auth/login.ts"]
        ai = Review(AI, True, "APPROVED", "", "c1")
        summ = Review(ME, False, "COMMENTED", "読んだ所：…", "c1")
        one = LineComment(ME, False, "db/migrations/1.sql", "c1")
        two = LineComment(ME, False, "src/auth/login.ts", "c1")
        self.assertFalse(run(files, [ai, summ], [one])[0])
        self.assertTrue(run(files, [ai, summ], [one, two])[0])

    def test_critical_bot_comments_do_not_count(self):
        files = ["db/x.sql"]
        r = [Review(AI, True, "APPROVED", "", "c1"), Review("jules[bot]", True, "COMMENTED", "ok", "c1")]
        self.assertFalse(run(files, r, [LineComment("jules[bot]", True, "db/x.sql", "c1")])[0])

    def test_critical_non_owner_does_not_count(self):
        files = ["db/x.sql"]
        r = [Review(AI, True, "APPROVED", "", "c1"), Review("eve", False, "COMMENTED", "ok", "c1")]
        self.assertFalse(run(files, r, [LineComment("eve", False, "db/x.sql", "c1")])[0])

    def test_later_critical_push_invalidates(self):
        files = ["db/x.sql"]
        cf = {"c1": ["db/x.sql"], "c2": ["db/x.sql"]}
        r = [Review(AI, True, "APPROVED", "", "c2"), Review(ME, False, "COMMENTED", "ok", "c1")]
        self.assertFalse(run(files, r, [LineComment(ME, False, "db/x.sql", "c1")], commits=("c1", "c2"), commit_files=cf)[0])

    def test_later_noncritical_push_keeps_line_comment_but_requires_summary(self):
        files = ["db/x.sql", "src/a.ts"]
        cf = {"c1": ["db/x.sql"], "c2": ["src/a.ts"]}
        lc = [LineComment(ME, False, "db/x.sql", "c1")]
        ai_c2 = Review(AI, True, "APPROVED", "", "c2")
        # 総括コメントが c1 のままだと通らない（修正コミットごとに最新のコミットへの総括コメントが要る）
        ok, lines = run(files, [ai_c2, Review(ME, False, "COMMENTED", "ok", "c1")], lc, commits=("c1", "c2"), commit_files=cf)
        self.assertFalse(ok)
        self.assertIn("✗ CODEOWNER の総括コメント（最新のコミット）", lines)
        self.assertIn("✓ `db/x.sql` に CODEOWNER の行コメント", lines)
        # c2 に総括コメントを付け直せば、db/x.sql の行コメントを付け直さずに通る
        ok, _ = run(files, [ai_c2, Review(ME, False, "COMMENTED", "ok", "c2")], lc, commits=("c1", "c2"), commit_files=cf)
        self.assertTrue(ok)

    def test_file_scoped_rereview_keeps_untouched_critical_file(self):
        files = ["db/x.sql", "src/auth/login.ts"]
        cf = {"c1": ["db/x.sql", "src/auth/login.ts"], "c2": ["src/auth/login.ts"]}
        reviews = [Review(AI, True, "APPROVED", "", "c2"), Review(ME, False, "COMMENTED", "読んだ", "c2")]
        lc_c1 = [
            LineComment(ME, False, "db/x.sql", "c1"),
            LineComment(ME, False, "src/auth/login.ts", "c1"),
        ]
        ok, lines = run(files, reviews, lc_c1, commits=("c1", "c2"), commit_files=cf)
        self.assertFalse(ok)
        self.assertIn("✓ `db/x.sql` に CODEOWNER の行コメント", lines)
        self.assertIn("✗ `src/auth/login.ts` に CODEOWNER の行コメント", lines)
        # 直した src/auth/login.ts にだけ行コメントを付ければ通る
        ok, _ = run(files, reviews, lc_c1 + [LineComment(ME, False, "src/auth/login.ts", "c2")],
                      commits=("c1", "c2"), commit_files=cf)
        self.assertTrue(ok)

    def test_signal_critical_rereview_only_modified_file(self):
        changes = [F("src/a.ts", additions=900), F("src/b.ts", additions=10)]
        res = risk.classify(CONF, changes)
        self.assertEqual(res.tier, "critical")
        self.assertEqual(res.critical_files, [])
        cf = {"c1": ["src/a.ts", "src/b.ts"], "c2": ["src/a.ts"]}
        reviews = [Review(AI, True, "APPROVED", "", "c2"), Review(ME, False, "COMMENTED", "読んだ", "c2")]
        lc_c1 = [LineComment(ME, False, "src/a.ts", "c1"), LineComment(ME, False, "src/b.ts", "c1")]
        ok, lines = gate.evaluate(CONF, res, head="c2", commits=["c1", "c2"], commit_files=cf,
                                  reviews=reviews, comments=lc_c1, codeowners=OWNERS, toured={})
        self.assertFalse(ok)
        self.assertIn("✗ `src/a.ts` に CODEOWNER の行コメント", lines)
        self.assertIn("✓ `src/b.ts` に CODEOWNER の行コメント", lines)
        ok, _ = gate.evaluate(CONF, res, head="c2", commits=["c1", "c2"], commit_files=cf,
                              reviews=reviews, comments=lc_c1 + [LineComment(ME, False, "src/a.ts", "c2")],
                              codeowners=OWNERS, toured={})
        self.assertTrue(ok)

    def test_escalated_rereview_only_modified_file(self):
        files = ["docs/a.md", "docs/b.md"]
        cf = {"c1": ["docs/a.md", "docs/b.md"], "c2": ["docs/a.md"]}
        reviews = [Review(AI, True, "APPROVED", "", "c2"), Review("bob", False, "COMMENTED", "読んだ", "c2")]
        lc_c1 = [LineComment("bob", False, "docs/a.md", "c1"), LineComment("bob", False, "docs/b.md", "c1")]
        ok, lines = run(files, reviews, lc_c1, commits=("c1", "c2"), commit_files=cf, escalated=True)
        self.assertFalse(ok)
        self.assertIn("✗ `docs/a.md` に CODEOWNER の行コメント", lines)
        self.assertIn("✓ `docs/b.md` に CODEOWNER の行コメント", lines)
        ok, _ = run(files, reviews, lc_c1 + [LineComment("bob", False, "docs/a.md", "c2")],
                      commits=("c1", "c2"), commit_files=cf, escalated=True)
        self.assertTrue(ok)

    def test_rewritten_history_requires_all_line_comments(self):
        files = ["db/x.sql", "src/auth/login.ts"]
        cf = {"c1_rebased": ["db/x.sql", "src/auth/login.ts"]}
        reviews = [Review(AI, True, "APPROVED", "", "c1_rebased"), Review(ME, False, "COMMENTED", "読んだ", "c1_rebased")]
        old_lc = [LineComment(ME, False, "db/x.sql", "c1"), LineComment(ME, False, "src/auth/login.ts", "c1")]
        ok, lines = run(files, reviews, old_lc, commits=("c1_rebased",), commit_files=cf)
        self.assertFalse(ok)
        self.assertIn("✗ `db/x.sql` に CODEOWNER の行コメント", lines)
        self.assertIn("✗ `src/auth/login.ts` に CODEOWNER の行コメント", lines)

    def test_partial_history_rewrite_requires_all_line_comments(self):
        files = ["db/x.sql", "src/auth/login.ts"]
        cf = {"c1": ["db/x.sql", "src/auth/login.ts"], "c2r": ["src/auth/login.ts"]}
        reviews = [Review(AI, True, "APPROVED", "", "c2r"), Review(ME, False, "COMMENTED", "読んだ", "c2r")]
        # c1 で両方をレビュー後、c2 で片方だけ直してレビューし、さらに c2 を c2r へ書き換えた場合
        lc = [
            LineComment(ME, False, "db/x.sql", "c1"),
            LineComment(ME, False, "src/auth/login.ts", "c2"),
            LineComment(ME, False, "src/auth/login.ts", "c2r"),
        ]
        ok, lines = run(files, reviews, lc, commits=("c1", "c2r"), commit_files=cf)
        self.assertFalse(ok)
        self.assertIn("✗ `db/x.sql` に CODEOWNER の行コメント", lines)
        self.assertIn("✓ `src/auth/login.ts` に CODEOWNER の行コメント", lines)
        # 書き換え後（c2r）に全対象ファイルの行コメントを付け直せば通る
        ok, _ = run(
            files,
            reviews,
            lc + [LineComment(ME, False, "db/x.sql", "c2r")],
            commits=("c1", "c2r"),
            commit_files=cf,
        )
        self.assertTrue(ok)

    def test_critical_ai_approval_must_be_on_head(self):
        files = ["db/x.sql"]
        cf = {"c1": ["db/x.sql"], "c2": ["src/a.ts"]}
        reviews = [Review(AI, True, "APPROVED", "", "c1"), Review(ME, False, "COMMENTED", "読んだ", "c2")]
        lc = [LineComment(ME, False, "db/x.sql", "c1")]
        ok, lines = run(files, reviews, lc, commits=("c1", "c2"), commit_files=cf)
        self.assertFalse(ok)
        self.assertIn(f"✗ AI のレビュー（{AI}）の承認", lines)

    def test_reused_login_does_not_count(self):
        files = ["db/x.sql"]
        r = [Review(AI, True, "APPROVED", "", "c1"), Review(ME, False, "COMMENTED", "読んだ", "c1", trusted=False)]
        self.assertFalse(run(files, r, [LineComment(ME, False, "db/x.sql", "c1", trusted=False)])[0])

    def test_team_owner_does_not_count_outsiders(self):
        owners = risk.parse_codeowners("* @org/team\n")
        res = risk.classify(CONF, [F("src/a.ts")])
        conf = {**CONF, "settings": {**CONF["settings"], "ai_reviewer": "none"}}

        def ok(trusted):
            review = Review("eve", False, "COMMENTED", "読んだ", "c1", trusted=trusted)
            return gate.evaluate(conf, res, head="c1", commits=["c1"], commit_files={"c1": ["src/a.ts"]},
                                 reviews=[review], comments=[], codeowners=owners, toured={})[0]

        self.assertFalse(ok(False))
        self.assertTrue(ok(True))

    def test_escalate_label_makes_docs_critical(self):
        self.assertFalse(run(["docs/a.md"], escalated=True)[0])

    def test_ai_none_uses_summary(self):
        conf = {**CONF, "settings": {**CONF["settings"], "ai_reviewer": "none"}}
        self.assertFalse(run(["src/a.ts"], conf=conf)[0])
        self.assertTrue(run(["src/a.ts"], [Review(ME, False, "COMMENTED", "ok", "c1")], conf=conf)[0])

    def test_critical_ignores_agent_marked_line_comment(self):
        ok, lines = run(
            ["db/x.sql"],
            reviews=[Review(AI, True, "APPROVED", "", "c1"), Review(ME, False, "COMMENTED", "読んだ", "c1")],
            comments=[LineComment(ME, False, "db/x.sql", "c1", body="直した\n\n_Generated by [Claude Code](https://claude.ai/code)_")],
        )
        self.assertFalse(ok)
        self.assertIn("✗ `db/x.sql` に CODEOWNER の行コメント", lines)

    def test_critical_ignores_reply_line_comment(self):
        ok, lines = run(
            ["db/x.sql"],
            reviews=[Review(AI, True, "APPROVED", "", "c1"), Review(ME, False, "COMMENTED", "読んだ", "c1")],
            comments=[LineComment(ME, False, "db/x.sql", "c1", body="直した：abc1234", is_reply=True)],
        )
        self.assertFalse(ok)
        self.assertIn("✗ `db/x.sql` に CODEOWNER の行コメント", lines)

    def test_critical_counts_human_line_comment_without_marker_or_reply(self):
        ok, lines = run(
            ["db/x.sql"],
            reviews=[Review(AI, True, "APPROVED", "", "c1"), Review(ME, False, "COMMENTED", "読んだ", "c1")],
            comments=[LineComment(ME, False, "db/x.sql", "c1", body="確認：制約とロールバックを確かめた")],
        )
        self.assertTrue(ok)
        self.assertIn("✓ `db/x.sql` に CODEOWNER の行コメント", lines)

    def test_critical_ignores_agent_marked_summary_review(self):
        ok, _ = run(
            ["db/x.sql"],
            reviews=[
                Review(AI, True, "APPROVED", "", "c1"),
                Review(ME, False, "COMMENTED", "読んだ\n\n_Generated by [Claude Code](https://claude.ai/code)_", "c1"),
            ],
            comments=[LineComment(ME, False, "db/x.sql", "c1", body="確認：問題なし")],
        )
        self.assertFalse(ok)


def user(login, association, kind="User"):
    return {"user": {"login": login, "type": kind}, "author_association": association}


class Collect(unittest.TestCase):
    def collect(self, reviews, comments, permissions):
        def paged(path):
            if path.endswith("/reviews"):
                return [{**r, "state": "COMMENTED", "body": "読んだ", "commit_id": "c1"} for r in reviews]
            if path.endswith("/comments"):
                return [{**c, "path": "db/x.sql", "original_commit_id": "c1"} for c in comments]
            return []

        def get(path):
            if path.endswith("/permission"):
                login = path.split("/")[-2]
                if login not in permissions:
                    raise urllib.error.HTTPError(path, 404, "not found", None, None)
                return {"permission": permissions[login]}
            return {}

        with mock.patch("github.paged", paged), mock.patch("github.get", get):
            return gate.collect("o/r", 1)

    def test_owner_counts_even_when_membership_is_private(self):
        item = user(ME, "CONTRIBUTOR")
        _, _, _, _, reviews, comments = self.collect([item], [item], {ME: "admin"})
        self.assertTrue(reviews[0].trusted)
        self.assertTrue(comments[0].trusted)

    def test_member_needs_no_permission_lookup(self):
        item = user(ME, "MEMBER")
        _, _, _, _, reviews, comments = self.collect([item], [item], {})
        self.assertTrue(reviews[0].trusted)
        self.assertTrue(comments[0].trusted)

    def test_account_without_write_is_not_trusted(self):
        item = user(ME, "NONE")
        _, _, _, _, reviews, comments = self.collect([item], [item], {ME: "read"})
        self.assertFalse(reviews[0].trusted)
        self.assertFalse(comments[0].trusted)

    def test_collect_fetches_paged_commit_files(self):
        import github as gh

        def fake_req(method, path, body=None):
            if path.endswith("/commits/c1?per_page=100"):
                return (
                    {"files": [{"filename": "db/a.sql"}]},
                    {"Link": f'<{gh.API}/repos/o/r/commits/c1?page=2>; rel="next"'},
                )
            if path == f"{gh.API}/repos/o/r/commits/c1?page=2":
                return {"files": [{"filename": "db/z.sql"}]}, {}
            return [], {}

        def fake_paged(path):
            if path.endswith("/commits"):
                return [{"sha": "c1"}]
            return []

        with (
            mock.patch("github.get", return_value={}),
            mock.patch("github.paged", fake_paged),
            mock.patch("github._req", fake_req),
        ):
            _, _, commits, commit_files, _, _ = gate.collect("o/r", 1)
        self.assertEqual(commits, ["c1"])
        self.assertEqual(commit_files, {"c1": ["db/a.sql", "db/z.sql"]})

    def test_unknown_permission_is_not_trusted(self):
        item = user(ME, "NONE")
        _, _, _, _, reviews, _ = self.collect([item], [], {})
        self.assertFalse(reviews[0].trusted)

    def test_bot_is_not_looked_up(self):
        item = user(AI, "NONE", "Bot")
        _, _, _, _, reviews, _ = self.collect([item], [], {})
        self.assertFalse(reviews[0].trusted)

    def test_collect_captures_reply_and_body(self):
        reply_item = {**user(ME, "MEMBER"), "body": "直した", "in_reply_to_id": 123}
        plain_item = {**user(ME, "MEMBER"), "body": "確認：OK"}
        _, _, _, _, _, comments = self.collect([], [reply_item, plain_item], {})
        self.assertTrue(comments[0].is_reply)
        self.assertEqual(comments[0].body, "直した")
        self.assertFalse(comments[1].is_reply)
        self.assertEqual(comments[1].body, "確認：OK")


class ExternalPr(unittest.TestCase):
    def make_pr(self, login, association, *, head_repo="o/r", kind="User", state="open"):
        repo_obj = {"full_name": head_repo, "html_url": f"https://github.com/{head_repo}"} if head_repo else None
        return {
            "state": state,
            "user": {"login": login, "type": kind},
            "author_association": association,
            "head": {"ref": "feat/x", "repo": repo_obj},
        }

    def run_check(self, pr, permissions=None):
        permissions = permissions or {}
        comments, patches = [], []

        def get(path):
            if path == "/repos/o/r/pulls/1":
                return pr
            if path.endswith("/permission"):
                login = path.split("/")[-2]
                if login not in permissions:
                    raise urllib.error.HTTPError(path, 404, "not found", None, None)
                return {"permission": permissions[login]}
            return {}

        def post(path, body):
            comments.append((path, body["body"]))

        def patch(path, body):
            patches.append((path, body))

        with mock.patch("github.get", get), mock.patch("github.post", post), mock.patch("github.patch", patch):
            closed = external_pr.run_pr("o/r", 1)
        return closed, comments, patches

    def test_private_member_same_repo_is_not_closed(self):
        for assoc in ("CONTRIBUTOR", "NONE"):
            pr = self.make_pr(ME, assoc)
            closed, comments, patches = self.run_check(pr, {ME: "admin"})
            self.assertFalse(closed)
            self.assertEqual(comments, [])
            self.assertEqual(patches, [])

    def test_public_member_same_repo_is_not_closed(self):
        pr = self.make_pr(ME, "MEMBER")
        closed, comments, patches = self.run_check(pr)
        self.assertFalse(closed)
        self.assertEqual(comments, [])
        self.assertEqual(patches, [])

    def test_same_repo_bot_is_not_closed(self):
        pr = self.make_pr("google-labs-jules[bot]", "NONE", kind="Bot")
        closed, comments, patches = self.run_check(pr)
        self.assertFalse(closed)
        self.assertEqual(comments, [])
        self.assertEqual(patches, [])

    def test_fork_pr_is_closed(self):
        for kind, head_repo in (("User", "forker/r"), ("Bot", "forker/r"), ("User", None)):
            pr = self.make_pr("forker", "NONE", head_repo=head_repo, kind=kind)
            closed, comments, patches = self.run_check(pr, {"forker": "admin"})
            self.assertTrue(closed)
            self.assertEqual(len(comments), 1)
            if head_repo:
                self.assertIn("https://github.com/forker/r/tree/feat/x", comments[0][1])
            self.assertEqual(patches, [("/repos/o/r/pulls/1", {"state": "closed"})])

    def test_outsider_same_repo_is_closed(self):
        for perms in ({"eve": "read"}, {"eve": "none"}, {}):
            pr = self.make_pr("eve", "NONE")
            closed, comments, patches = self.run_check(pr, perms)
            self.assertTrue(closed)
            self.assertEqual(len(comments), 1)
            self.assertNotIn("フォークのブランチ", comments[0][1])
            self.assertEqual(patches, [("/repos/o/r/pulls/1", {"state": "closed"})])


class BypassTests(unittest.TestCase):
    def test_is_bypassed(self):
        self.assertEqual(bypass.is_bypassed([{"context": "review-gate", "state": "success"}]), (False, "success"))
        self.assertEqual(bypass.is_bypassed([{"context": "review-gate", "state": "pending"}]), (True, "pending"))
        self.assertEqual(bypass.is_bypassed([{"context": "check", "state": "success"}]), (True, "なし"))
        self.assertEqual(bypass.is_bypassed([]), (True, "なし"))

    def run_record(self, pr, statuses, comments=None):
        import github as gh
        posted = []
        orig_get, orig_paged, orig_post = gh.get, gh.paged, gh.post
        gh.get = lambda path: pr if path.endswith("/pulls/1") else None
        gh.paged = lambda path: statuses if path.endswith("/statuses") else (comments or [])
        gh.post = lambda path, body: posted.append((path, body))
        try:
            res = bypass.record_bypass("o/r", 1)
        finally:
            gh.get, gh.paged, gh.post = orig_get, orig_paged, orig_post
        return res, posted

    def test_record_bypass_when_pending(self):
        pr = {"merged": True, "head": {"sha": "abc"}, "labels": [], "merged_by": {"login": "owner"}}
        res, posted = self.run_record(pr, [{"context": "review-gate", "state": "pending"}])
        self.assertTrue(res)
        self.assertEqual(posted[0], ("/repos/o/r/issues/1/labels", {"labels": ["review:bypassed"]}))
        self.assertEqual(posted[1][0], "/repos/o/r/issues/1/comments")
        self.assertIn("@owner", posted[1][1]["body"])
        self.assertIn("`pending`", posted[1][1]["body"])

    def test_no_bypass_when_success_or_unmerged(self):
        pr_ok = {"merged": True, "head": {"sha": "abc"}, "labels": [], "merged_by": {"login": "owner"}}
        res, posted = self.run_record(pr_ok, [{"context": "review-gate", "state": "success"}])
        self.assertFalse(res)
        self.assertEqual(posted, [])

        pr_closed = {"merged": False, "head": {"sha": "abc"}, "labels": []}
        res, posted = self.run_record(pr_closed, [])
        self.assertFalse(res)
        self.assertEqual(posted, [])

    def test_record_bypass_idempotent(self):
        pr = {"merged": True, "head": {"sha": "abc"}, "labels": [{"name": "review:bypassed"}], "merged_by": {"login": "owner"}}
        res, posted = self.run_record(
            pr, [], comments=[{"user": {"login": bypass.BOT_LOGIN}, "body": f"{bypass.MARK}\nalready"}]
        )
        self.assertTrue(res)
        self.assertEqual(posted, [])

    def test_record_bypass_ignores_spoofed_comment(self):
        pr = {"merged": True, "head": {"sha": "abc"}, "labels": [{"name": "review:bypassed"}], "merged_by": {"login": "owner"}}
        res, posted = self.run_record(
            pr,
            [{"context": "review-gate", "state": "pending"}],
            comments=[{"user": {"login": "outsider"}, "body": f"> {bypass.MARK}"}],
        )
        self.assertTrue(res)
        self.assertEqual(len(posted), 1)
        self.assertEqual(posted[0][0], "/repos/o/r/issues/1/comments")

    def test_record_bypass_ignores_status_after_merge(self):
        pr = {
            "merged": True,
            "merged_at": "2026-12-04T10:00:00Z",
            "head": {"sha": "abc"},
            "labels": [],
            "merged_by": {"login": "owner"},
        }
        statuses = [
            {"context": "review-gate", "state": "success", "created_at": "2026-12-04T10:00:05Z"},
            {"context": "review-gate", "state": "pending", "created_at": "2026-12-04T09:59:50Z"},
        ]
        res, posted = self.run_record(pr, statuses)
        self.assertTrue(res)
        self.assertEqual(posted[0], ("/repos/o/r/issues/1/labels", {"labels": ["review:bypassed"]}))
        self.assertIn("`pending`", posted[1][1]["body"])

    def test_record_bypass_uses_paged_statuses(self):
        pr = {"merged": True, "head": {"sha": "abc"}, "labels": [], "merged_by": {"login": "owner"}}
        statuses = [{"context": f"ctx-{i}", "state": "success"} for i in range(35)] + [
            {"context": "review-gate", "state": "success"}
        ]
        res, posted = self.run_record(pr, statuses)
        self.assertFalse(res)
        self.assertEqual(posted, [])


if __name__ == "__main__":
    unittest.main()
