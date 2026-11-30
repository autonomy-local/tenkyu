import { Hono } from "hono";
import { issueCsrfToken } from "../ui/csrf";
import { renderPage } from "../ui/layout";
import { LoginPage } from "../ui/login";

/** ログインの画面の道（`/auth/*`）。 */
export const auth = new Hono();

// メールアドレスの入力の画面。POST の処理は今-15d で足す
auth.get("/login", async (c) => {
  const csrfToken = issueCsrfToken(c);
  // CSRF のトークンを入れた画面なので、途中のキャッシュに残さない
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(LoginPage({ csrfToken })));
});
