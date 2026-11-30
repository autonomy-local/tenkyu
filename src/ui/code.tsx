import { CODE_DIGITS } from "../verifiers/email-code/code";
import { CSRF_FIELD_NAME } from "./csrf";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

type CodePageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
};

/** 確認コードの入力の画面（GET /auth/code）。送信の処理（POST）は今-15e。 */
export const CodePage = ({ csrfToken }: CodePageProps) => (
  <Layout title="確認のコード">
    <h1 class={classes.heading}>確認のコード</h1>
    <p class={classes.lead}>
      メールでお送りした{CODE_DIGITS}けたのコードを入れてください。
    </p>
    <form method="post" action="/auth/code">
      <input type="hidden" name={CSRF_FIELD_NAME} value={csrfToken} />
      <div class={classes.field}>
        <label class={classes.label} for="code">
          確認のコード
        </label>
        <input
          class={classes.input}
          id="code"
          name="code"
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          pattern={`[0-9]{${CODE_DIGITS}}`}
          maxlength={CODE_DIGITS}
          spellcheck={false}
          required
        />
      </div>
      <button class={classes.button} type="submit">
        ログインする
      </button>
    </form>
    <p class={classes.lead}>
      <a href="/auth/login">メールアドレスを入れ直す</a>
    </p>
  </Layout>
);
