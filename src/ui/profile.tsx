import { CSRF_FIELD_NAME } from "./csrf";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

/** 表示名として受け付ける最大の文字数（Unicode のコードポイント数） */
export const PROFILE_NAME_MAX_LENGTH = 100;

type ProfilePageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
  /** 現在の表示名、または入れ直すときに前に入れた値 */
  name?: string;
  /** 断ったときの文言（空文字、長さの超過）。POST /auth/profile で入れる */
  error?: string;
  /** 保存が成功したときに true にする */
  saved?: boolean;
};

/**
 * 表示名の設定・変更の画面（GET /auth/profile）。
 * 断ったときは POST /auth/profile も文言つきで返す。
 */
export const ProfilePage = ({
  csrfToken,
  name,
  error,
  saved,
}: ProfilePageProps) => (
  <Layout title="表示名">
    <h1 class={classes.heading}>表示名</h1>
    <p class={classes.lead}>
      サービスで表示される名前を設定・変更できます（{PROFILE_NAME_MAX_LENGTH}
      文字以内）。
    </p>
    {saved && (
      <p class={classes.lead} role="status">
        表示名を保存しました。
      </p>
    )}
    {error && (
      <p class={classes.lead} role="alert">
        {error}
      </p>
    )}
    <form method="post" action="/auth/profile">
      <input type="hidden" name={CSRF_FIELD_NAME} value={csrfToken} />
      <div class={classes.field}>
        <label class={classes.label} for="name">
          表示名
        </label>
        <input
          class={classes.input}
          id="name"
          name="name"
          type="text"
          autocomplete="name"
          maxlength={PROFILE_NAME_MAX_LENGTH}
          value={name}
          required
        />
      </div>
      <button class={classes.button} type="submit">
        保存する
      </button>
    </form>
  </Layout>
);
