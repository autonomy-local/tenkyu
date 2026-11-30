import { Hono } from "hono";
import { SERVICE_HEADER } from "../contract";
import { buildClearSessionCookie, readSessionCookie } from "../sessions/cookie";
import { SessionStore } from "../sessions/store";
import { csrfProtection, issueCsrfToken } from "../ui/csrf";
import { renderPage } from "../ui/layout";
import { LoginPage } from "../ui/login";
import { LoggedOutPage, LogoutPage } from "../ui/logout";

/** ログインの画面の道（`/auth/*`）。 */
export const auth = new Hono<{ Bindings: { DB: D1Database } }>();

// メールアドレスの入力の画面。POST の処理は今-15d で足す
auth.get("/login", async (c) => {
  const csrfToken = issueCsrfToken(c);
  // CSRF のトークンを入れた画面なので、途中のキャッシュに残さない
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(LoginPage({ csrfToken })));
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
