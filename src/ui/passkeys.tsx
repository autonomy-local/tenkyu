import type { PasskeySummary } from "../verifiers/passkey/manage";
import { CSRF_FIELD_NAME } from "./csrf";
import { classes } from "./generated/styles";
import { Layout } from "./layout";

type PasskeysPageProps = {
  /** フォームの隠し項目に入れる CSRF のトークン（src/ui/csrf.ts の issueCsrfToken） */
  csrfToken: string;
  /** 表示するパスキーの一覧 */
  passkeys: PasskeySummary[];
  /** 操作が成功したときの文言（名前の変更・削除） */
  status?: string;
  /** 断ったときの文言（空文字・見つからない） */
  error?: string;
};

const formatDateTime = (epochSeconds: number): string =>
  new Date(epochSeconds * 1000).toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
  });

/**
 * パスキーの一覧・名前の変更・削除の画面（GET /auth/passkeys）。
 * 名前の変更と削除はフォームの POST + CSRF 保護で動かす。
 */
export const PasskeysPage = ({
  csrfToken,
  passkeys,
  status,
  error,
}: PasskeysPageProps) => (
  <Layout title="パスキーの管理">
    <h1 class={classes.heading}>パスキーの管理</h1>
    <p class={classes.lead}>
      登録されているパスキーの名前を変えたり、削除したりできます。
      <br />
      <a href="/auth/passkeys/register">新しいパスキーを登録する</a>
    </p>
    {status && (
      <p class={classes.lead} role="status">
        {status}
      </p>
    )}
    {error && (
      <p class={classes.lead} role="alert">
        {error}
      </p>
    )}
    {passkeys.length === 0 ? (
      <p class={classes.lead}>登録されているパスキーはありません。</p>
    ) : (
      <ul class={classes.list}>
        {passkeys.map((pk) => (
          <li class={classes.card} key={pk.id}>
            <h2 class={classes.cardTitle}>{pk.name}</h2>
            <p class={classes.meta}>
              登録日: {formatDateTime(pk.created_at)}
              <br />
              最後に使った日:{" "}
              {pk.last_used_at === null
                ? "未使用"
                : formatDateTime(pk.last_used_at)}
            </p>
            <form method="post" action={`/auth/passkeys/${pk.id}/rename`}>
              <input type="hidden" name={CSRF_FIELD_NAME} value={csrfToken} />
              <div class={classes.field}>
                <label class={classes.label} for={`name-${pk.id}`}>
                  新しい名前
                </label>
                <input
                  class={classes.input}
                  id={`name-${pk.id}`}
                  name="name"
                  type="text"
                  value={pk.name}
                  required
                />
              </div>
              <button class={classes.button} type="submit">
                名前を変更する
              </button>
            </form>
            <form
              method="post"
              action={`/auth/passkeys/${pk.id}/delete`}
              class={classes.dangerForm}
            >
              <input type="hidden" name={CSRF_FIELD_NAME} value={csrfToken} />
              <button class={classes.dangerButton} type="submit">
                このパスキーを削除する
              </button>
            </form>
          </li>
        ))}
      </ul>
    )}
  </Layout>
);
