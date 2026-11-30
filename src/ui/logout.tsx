import { CSRF_FIELD_NAME } from "./csrf";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

type LogoutPageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
};

/** ログアウトの確認の画面（GET /auth/logout）。送信すると POST /auth/logout に進む。 */
export const LogoutPage = ({ csrfToken }: LogoutPageProps) => (
  <Layout title="ログアウト">
    <h1 class={classes.heading}>ログアウト</h1>
    <p class={classes.lead}>この端末からログアウトしますか。</p>
    <form method="post" action="/auth/logout">
      <input type="hidden" name={CSRF_FIELD_NAME} value={csrfToken} />
      <button class={classes.button} type="submit">
        ログアウトする
      </button>
    </form>
  </Layout>
);

/** ログアウトを終えたことを伝える画面（POST /auth/logout の応答）。 */
export const LoggedOutPage = () => (
  <Layout title="ログアウトしました">
    <h1 class={classes.heading}>ログアウトしました</h1>
    <p class={classes.lead}>この端末からログアウトしました。</p>
  </Layout>
);
