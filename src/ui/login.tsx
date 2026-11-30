import { CSRF_FIELD_NAME } from "./csrf";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

type LoginPageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
};

/** メールアドレスの入力の画面（GET /auth/login）。送信の処理（POST）は今-15d。 */
export const LoginPage = ({ csrfToken }: LoginPageProps) => (
  <Layout title="ログイン">
    <h1 class={classes.heading}>ログイン</h1>
    <p class={classes.lead}>
      メールアドレスを入れてください。確認のコードをお送りします。
    </p>
    <form method="post" action="/auth/login">
      <input type="hidden" name={CSRF_FIELD_NAME} value={csrfToken} />
      <div class={classes.field}>
        <label class={classes.label} for="email">
          メールアドレス
        </label>
        <input
          class={classes.input}
          id="email"
          name="email"
          type="email"
          inputmode="email"
          autocomplete="email"
          autocapitalize="off"
          spellcheck={false}
          required
        />
      </div>
      <button class={classes.button} type="submit">
        確認のコードを送る
      </button>
    </form>
  </Layout>
);
