import { PENDING_LOGIN_FIELD_NAME } from "../pending-logins";
import { CODE_DIGITS } from "../verifiers/email-code/code";
import { CSRF_FIELD_NAME } from "./csrf";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

type CodePageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
  /** 途中の状態の ID（POST /auth/login で作った値）。POST /auth/code の本文で返す */
  pendingLoginId?: string;
  /** 断ったときの文言（コードの誤り、期限切れなど）。POST /auth/code で入れる */
  error?: string;
};

/** 確認コードの入力の画面（GET /auth/code）。断ったときは POST /auth/code も文言つきで返す。 */
export const CodePage = ({
  csrfToken,
  pendingLoginId,
  error,
}: CodePageProps) => (
  <Layout title="確認のコード">
    <h1 class={classes.heading}>確認のコード</h1>
    <p class={classes.lead}>
      メールでお送りした{CODE_DIGITS}けたのコードを入れてください。
    </p>
    {error && (
      <p class={classes.lead} role="alert">
        {error}
      </p>
    )}
    <form method="post" action="/auth/code">
      <input type="hidden" name={CSRF_FIELD_NAME} value={csrfToken} />
      {pendingLoginId && (
        <input
          type="hidden"
          name={PENDING_LOGIN_FIELD_NAME}
          value={pendingLoginId}
        />
      )}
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
