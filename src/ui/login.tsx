import { CSRF_FIELD_NAME } from "./csrf";
import { passkeyLoginScript } from "./generated/passkey-login";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

/** 戻り先を入れる、クエリと隠し項目の名前 */
export const RETURN_TO_FIELD_NAME = "return_to";

type LoginPageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
  /** 断ったときの文言（形の誤り、頻度の制限、送信の失敗）。POST /auth/login で入れる */
  error?: string;
  /** 入れ直すときに、前に入れた値を残す */
  email?: string;
  /** ログインのあとの戻り先（sanitizeReturnTo を通した値）。隠し項目で POST /auth/login に渡す */
  returnTo?: string;
};

/** メールアドレスの入力の画面（GET /auth/login）。断ったときは POST /auth/login も文言つきで返す。 */
export const LoginPage = ({
  csrfToken,
  error,
  email,
  returnTo,
}: LoginPageProps) => {
  const registerTarget =
    returnTo && returnTo !== "/"
      ? `/auth/passkeys/register?return_to=${encodeURIComponent(returnTo)}`
      : "/auth/passkeys/register";
  const recoveryHref = `/auth/login?return_to=${encodeURIComponent(registerTarget)}`;

  return (
    <Layout title="ログイン">
      <h1 class={classes.heading}>ログイン</h1>
      <div
        id="passkey-login"
        data-return-to={returnTo ?? ""}
        data-button-class={classes.button}
        data-section-class={classes.passkeySection}
        data-divider-class={classes.divider}
        data-error-class={classes.alert}
      />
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
        {returnTo && returnTo !== "/" && (
          <input type="hidden" name={RETURN_TO_FIELD_NAME} value={returnTo} />
        )}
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
      <p class={classes.lead}>
        端末をなくしたときは、
        <a href={recoveryHref}>
          確認のコードでログインして新しいパスキーを登録
        </a>
        できます。
      </p>
      <script
        type="module"
        dangerouslySetInnerHTML={{ __html: passkeyLoginScript }}
      />
    </Layout>
  );
};
