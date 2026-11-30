import { recordEvent } from "../../events/record";
import { findPrincipalId, link } from "../../identities/index";
import type { PrincipalLedger } from "../../principals/types";
import { hashDestination } from "./issue";
import {
  type VerifyEmailCodeFailure,
  type VerifyEmailCodeOptions,
  verifyEmailCode,
} from "./verify";

/** identities の provider に入れる、メールの確認コードの手段の名前 */
export const EMAIL_CODE_PROVIDER = "email_code";

export type VerifyAndResolveOptions = VerifyEmailCodeOptions & {
  /** 主体の台帳。ひもづいた主体がなければ、ここで作る */
  ledger: PrincipalLedger;
  /** ログインしようとしているサービスの名前（auth_events の service） */
  service: string;
};

export type ResolvePrincipalFailure =
  /** メールアドレスの行が無効化されている */
  | "identity_disabled"
  /** 台帳で主体を作れなかった */
  | "ledger_error";

export type VerifyAndResolveResult =
  | {
      ok: true;
      principalId: string;
      /** この呼び出しで主体を新しく作ったか */
      created: boolean;
    }
  | { ok: false; reason: VerifyEmailCodeFailure | ResolvePrincipalFailure };

/** 無効化した行も含めて、メールアドレスの行があり、無効化されているか */
const isDisabled = async (
  db: D1Database,
  subject: string,
): Promise<boolean> =>
  (await db
    .prepare(
      "SELECT 1 FROM identities WHERE provider = ? AND provider_subject = ? AND disabled_at IS NOT NULL",
    )
    .bind(EMAIL_CODE_PROVIDER, subject)
    .first()) !== null;

/**
 * コードを確かめ、成功したらメールアドレスの持ち主の主体の ID を返す。
 * identities（provider は email_code、識別子はメールアドレスの鍵つきハッシュ）から主体を引き、
 * なければ台帳で作ってひもづける。検証の段階は auth_events に残す（メールアドレスとコードは入れない）。
 */
export const verifyAndResolvePrincipal = async (
  email: string,
  code: string,
  options: VerifyAndResolveOptions,
): Promise<VerifyAndResolveResult> => {
  const now = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  const { db, ledger } = options;

  const verified = await verifyEmailCode(email, code, {
    db,
    hashKey: options.hashKey,
    now: () => now,
  });
  await recordEvent(db, {
    type: "code_verify",
    service: options.service,
    method: "email_code",
    result: verified.ok ? "success" : "failure",
    occurredAt: now,
  });
  if (!verified.ok) return verified;

  // email_codes.destination_hash と同じ値（正規化したメールアドレスの鍵つきハッシュ）
  const subject = await hashDestination(email, options.hashKey);
  const existing = await findPrincipalId(db, EMAIL_CODE_PROVIDER, subject);
  if (existing !== null)
    return { ok: true, principalId: existing, created: false };

  // 無効化した行があるときは、主体を作り直さない
  if (await isDisabled(db, subject))
    return { ok: false, reason: "identity_disabled" };

  const created = await ledger.createPrincipal();
  if (!created.ok) return { ok: false, reason: "ledger_error" };
  const principalId = created.value.principal_id;

  const linked = await link(db, principalId, EMAIL_CODE_PROVIDER, subject, {
    now: () => now,
  });
  if (linked.ok) return { ok: true, principalId, created: true };

  // 同じメールアドレスの初回のログインが同時に走り、先にひもづいた。先の主体を使う
  // （ここで作った主体は、どこにもひもづかないまま台帳に残る）
  const winner = await findPrincipalId(db, EMAIL_CODE_PROVIDER, subject);
  if (winner !== null) return { ok: true, principalId: winner, created: false };
  return { ok: false, reason: "identity_disabled" };
};
