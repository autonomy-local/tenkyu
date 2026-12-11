import { verifyCode } from "./code";
import { hashDestination } from "./issue";

/** 1つのコードに許す入力の回数。これに達したコードは無効になる */
export const MAX_ATTEMPTS = 5;

export type VerifyEmailCodeOptions = {
  db: D1Database;
  /** 宛先とコードの鍵つきハッシュの鍵（発行と同じ値） */
  hashKey: string;
  /** 今の時刻（UNIX エポック秒）。既定は Date.now() */
  now?: () => number;
};

export type VerifyEmailCodeFailure =
  /** その宛先に発行したコードがない */
  | "not_found"
  /** 期限が切れている */
  | "expired"
  /** 一度使われている */
  | "consumed"
  /** 入力の回数の上限に達している */
  | "too_many_attempts"
  /** コードが一致しない */
  | "mismatch"
  /** 照合のあいだに、同じ宛先へ新しいコードが発行された */
  | "superseded";

export type VerifyEmailCodeResult =
  | { ok: true; id: string }
  | { ok: false; reason: VerifyEmailCodeFailure };

type CodeRow = {
  id: string;
  code_hash: string;
  expires_at: number;
  attempt_count: number;
  consumed_at: number | null;
};

const COLUMNS = "id, code_hash, expires_at, attempt_count, consumed_at";

/** 宛先に最後に発行したコードの id を返す副問い合わせ（宛先のハッシュを1つ束縛する） */
const LATEST_ID =
  "SELECT id FROM email_codes WHERE destination_hash = ? ORDER BY created_at DESC, rowid DESC LIMIT 1";

const latestCode = (
  db: D1Database,
  destinationHash: string,
): Promise<CodeRow | null> =>
  db
    .prepare(`SELECT ${COLUMNS} FROM email_codes WHERE id = (${LATEST_ID})`)
    .bind(destinationHash)
    .first<CodeRow>();

const codeById = (db: D1Database, id: string): Promise<CodeRow | null> =>
  db
    .prepare(`SELECT ${COLUMNS} FROM email_codes WHERE id = ?`)
    .bind(id)
    .first<CodeRow>();

/** 使えない理由。使えるなら null */
const unusableReason = (
  row: CodeRow,
  now: number,
): VerifyEmailCodeFailure | null => {
  if (row.consumed_at !== null) return "consumed";
  if (row.expires_at <= now) return "expired";
  if (row.attempt_count >= MAX_ATTEMPTS) return "too_many_attempts";
  return null;
};

/**
 * 宛先のハッシュに届いたコードを確かめる。照合するのは、その宛先に最後に発行したコードだけ。
 * 照合の前に入力の回数を1つ増やし（上限で無効）、一致したら使用済みにする（一度だけ）。
 * 回数の加算と使用済みへの書き換えは条件つきの UPDATE で行い、同時の入力でも上限と一度きりを越えない。
 * 使用済みにする UPDATE は、その行がまだ宛先の最新のコードであることも同じ文で確かめる。
 * 宛先とコードはログに出さない（docs/events.md）。
 */
export const verifyEmailCodeByHash = async (
  destinationHash: string,
  code: string,
  options: VerifyEmailCodeOptions,
): Promise<VerifyEmailCodeResult> => {
  const now = (options.now ?? (() => Math.floor(Date.now() / 1000)))();

  const row = await latestCode(options.db, destinationHash);
  if (!row) return { ok: false, reason: "not_found" };
  const unusable = unusableReason(row, now);
  if (unusable) return { ok: false, reason: unusable };

  const counted = await options.db
    .prepare(
      "UPDATE email_codes SET attempt_count = attempt_count + 1 WHERE id = ? AND consumed_at IS NULL AND attempt_count < ? AND expires_at > ?",
    )
    .bind(row.id, MAX_ATTEMPTS, now)
    .run();
  if (counted.meta.changes !== 1) {
    // 読んでから書くまでのあいだに、ほかの入力で使用済みか上限になった
    const current = await codeById(options.db, row.id);
    const reason = current ? unusableReason(current, now) : null;
    return { ok: false, reason: reason ?? "too_many_attempts" };
  }

  if (!(await verifyCode(code.trim(), row.code_hash, options.hashKey)))
    return { ok: false, reason: "mismatch" };

  const consumed = await options.db
    .prepare(
      `UPDATE email_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND id = (${LATEST_ID})`,
    )
    .bind(now, row.id, destinationHash)
    .run();
  if (consumed.meta.changes !== 1) {
    // ほかの入力で使用済みになったか、照合のあいだに新しいコードが発行された
    const current = await codeById(options.db, row.id);
    return {
      ok: false,
      reason: current?.consumed_at != null ? "consumed" : "superseded",
    };
  }
  return { ok: true, id: row.id };
};

/**
 * 宛先に届いたコードを確かめる。
 * `verifyEmailCodeByHash` に宛先の鍵つきハッシュを渡す。
 */
export const verifyEmailCode = async (
  email: string,
  code: string,
  options: VerifyEmailCodeOptions,
): Promise<VerifyEmailCodeResult> =>
  verifyEmailCodeByHash(
    await hashDestination(email, options.hashKey),
    code,
    options,
  );
