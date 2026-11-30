import { Hono } from "hono";
import { SERVICE_HEADER } from "../contract";
import { type MailEnv, selectMailSender } from "../mail";
import type { MailSender } from "../mail/types";
import { buildClearSessionCookie, readSessionCookie } from "../sessions/cookie";
import { SessionStore } from "../sessions/store";
import { CodePage } from "../ui/code";
import { csrfProtection, issueCsrfToken } from "../ui/csrf";
import { renderPage } from "../ui/layout";
import { LoginPage } from "../ui/login";
import { LoggedOutPage, LogoutPage } from "../ui/logout";
import { issueCode } from "../verifiers/email-code/issue";

type AuthEnv = {
  Bindings: MailEnv & {
    DB: D1Database;
    /** 宛先とコードの鍵つきハッシュの鍵（Workers の秘密の値。src/verifiers/email-code/issue.ts） */
    EMAIL_HASH_KEY?: string;
  };
  Variables: {
    /** 送信の中身。前で入れてあればそれを使い、なければ設定の `MAILER` から選ぶ（テストで差し替える口） */
    mail?: MailSender;
  };
};

/** ログインの画面の道（`/auth/*`）。 */
export const auth = new Hono<AuthEnv>();

/** メールアドレスとして受け付ける形。中身の正しさはコードが届くかで確かめるので、ここでは形だけを見る */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;
const EMAIL_MAX_LENGTH = 254;

// メールアドレスの入力の画面
auth.get("/login", async (c) => {
  const csrfToken = issueCsrfToken(c);
  // CSRF のトークンを入れた画面なので、途中のキャッシュに残さない
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(LoginPage({ csrfToken })));
});

// メールアドレスを受け、確認コードを発行して、コードの入力の画面に送る
auth.post("/login", csrfProtection(), async (c) => {
  const form = await c.req.parseBody();
  const email = typeof form.email === "string" ? form.email.trim() : "";

  // 断ったときは、入力の画面を文言つきで返し直す（トークンも作り直す）
  const retry = async (
    error: string,
    status: 400 | 429 | 503,
    value = email,
  ) => {
    const csrfToken = issueCsrfToken(c);
    c.header("Cache-Control", "no-store");
    return c.html(
      await renderPage(LoginPage({ csrfToken, error, email: value })),
      status,
    );
  };

  if (
    email === "" ||
    email.length > EMAIL_MAX_LENGTH ||
    !EMAIL_PATTERN.test(email)
  ) {
    return retry("メールアドレスの形が正しくありません。", 400);
  }

  const hashKey = c.env.EMAIL_HASH_KEY;
  if (!hashKey) throw new Error("EMAIL_HASH_KEY が空です");

  const result = await issueCode(email, {
    db: c.env.DB,
    mail: c.get("mail") ?? selectMailSender(c.env),
    hashKey,
  });
  if (!result.ok) {
    return result.reason === "rate_limited"
      ? retry(
          "確認のコードを続けて送ることはできません。届いたメールのコードを使うか、しばらく待ってからもう一度お試しください。",
          429,
        )
      : retry(
          "確認のコードを送れませんでした。しばらく待ってからもう一度お試しください。",
          503,
        );
  }
  return c.redirect("/auth/code", 303);
});

// 確認コードの入力の画面。POST の処理（コードの検証）は今-15e で足す
auth.get("/code", async (c) => {
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(CodePage({ csrfToken })));
});

// ログアウトの確認の画面。GET では何も変えない（リンクの先読みなどで切れないように）
auth.get("/logout", async (c) => {
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(LogoutPage({ csrfToken })));
});

// CSRF を確かめてから、この端末のセッションを失効させ、クッキーを消す。
// ほかの端末のセッションには触れない（Issue #111 の「やらないこと」）
auth.post("/logout", csrfProtection(), async (c) => {
  // 要求元のサービスがわからないと失効させられない（docs/contract.md の 1.3 で必須）。
  // 失効させずに「ログアウトしました」と見せないよう、クッキーも消さずに断る
  const service = c.req.header(SERVICE_HEADER);
  if (!service) return c.text("Bad Request", 400);
  const token = readSessionCookie(c.req.raw);
  if (token) {
    await new SessionStore(c.env.DB).logout(token, service);
  }
  // 失効させる行がなくても（期限切れ・別のサービス・クッキーなし）、クッキーは消す
  c.header("Set-Cookie", buildClearSessionCookie(), { append: true });
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(LoggedOutPage()));
});
