import { CSRF_FIELD_NAME } from "./csrf";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

type RecoverPageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
  /** 断ったときの文言。POST /auth/recover で入れる */
  error?: string;
  /** 入れ直すときに、前に入れたメールアドレスを残す */
  email?: string;
};

/** 回復コードと新しいメールアドレスの入力画面（GET /auth/recover）。 */
export const RecoverPage = ({ csrfToken, error, email }: RecoverPageProps) => (
  <Layout title="アカウントの回復">
    <h1 class={classes.heading}>アカウントの回復</h1>
    <p class={classes.lead}>
      担当者から受け取った回復コードと、新しく使うメールアドレスを入れてください。
    </p>
    {error && (
      <p class={classes.lead} role="alert">
        {error}
      </p>
    )}
    <form method="post" action="/auth/recover">
      <input type="hidden" name={CSRF_FIELD_NAME} value={csrfToken} />
      <div class={classes.field}>
        <label class={classes.label} for="code">
          回復コード
        </label>
        <input
          class={classes.input}
          id="code"
          name="code"
          type="text"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          required
        />
      </div>
      <div class={classes.field}>
        <label class={classes.label} for="email">
          新しいメールアドレス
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
        メールアドレスをひもづける
      </button>
    </form>
    <p class={classes.lead}>
      <a href="/auth/login">ログイン画面に戻る</a>
    </p>
  </Layout>
);

/** 回復が完了したときの画面（POST /auth/recover 成功時）。 */
export const RecoverSuccessPage = () => (
  <Layout title="アカウントを回復しました">
    <h1 class={classes.heading}>アカウントを回復しました</h1>
    <p class={classes.lead}>
      新しいメールアドレスをアカウントにひもづけました。安全のため、これまでのログイン状態はすべて終了しています。
    </p>
    <p class={classes.lead}>
      <a href="/auth/login">新しいメールアドレスでログインする</a>
    </p>
  </Layout>
);
