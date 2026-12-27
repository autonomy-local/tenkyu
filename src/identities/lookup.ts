import type { LookupIdentityFailureReason } from "../contract";
import { EMAIL_CODE_PROVIDER, isValidEmail, normalizeEmail } from "./register";

export type LookupEmailIdentityInput = {
  db: D1Database;
  email: unknown;
  service: unknown;
  /** 照会を許可するサービス識別子の集合 */
  allowedServices: ReadonlySet<string>;
  /** 正規化済みメールアドレスを provider_subject 用のハッシュにする関数 */
  hashEmail: (normalizedEmail: string) => Promise<string>;
};

export type LookupEmailIdentityResult =
  | { ok: true; principalId: string | null }
  | { ok: false; reason: LookupIdentityFailureReason };

/**
 * メールアドレスから、有効な `email_code` の結び付けのある主体を引く。
 * 見つからないときと無効化済みのときは区別せず null を返す。メールアドレスは保存も記録もしない
 */
export const lookupEmailIdentity = async (
  input: LookupEmailIdentityInput,
): Promise<LookupEmailIdentityResult> => {
  if (typeof input.email !== "string" || typeof input.service !== "string") {
    return { ok: false, reason: "invalid_request" };
  }
  if (!input.allowedServices.has(input.service.trim())) {
    return { ok: false, reason: "forbidden" };
  }
  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) return { ok: false, reason: "invalid_request" };

  const row = await input.db
    .prepare(
      "SELECT sub FROM identities WHERE provider = ? AND provider_subject = ? AND disabled_at IS NULL",
    )
    .bind(EMAIL_CODE_PROVIDER, await input.hashEmail(email))
    .first<{ sub: string }>();
  return { ok: true, principalId: row?.sub ?? null };
};
