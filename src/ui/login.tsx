import { CSRF_FIELD_NAME } from "./csrf";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

type LoginPageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
  /** 断ったときの文言（形の誤り、頻度の制限、送信の失敗）。POST /auth/login で入れる */
  error?: string;
  /** 入れ直すときに、前に入れた値を残す */
  email?: string;
};

/** メールアドレスの入力の画面（GET /auth/login）。断ったときは POST /auth/login も文言つきで返す。 */
export const LoginPage = ({ csrfToken, error, email }: LoginPageProps) => (
  <Layout title="ログイン">
    <h1 class={classes.heading}>ログイン</h1>
    <p class={classes.lead}>
      メールアドレスを入れてください。確認のコードをお送りします。
    </p>
    {error && (
      <p class={classes.lead} role="alert">
        {error}
      </p>
    )}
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
          value={email}
          required
        />
      </div>
      <button class={classes.button} type="submit">
        確認のコードを送る
      </button>
    </form>
  </Layout>
);
