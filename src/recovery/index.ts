import { recordEvent } from "../events/record";
import { link } from "../identities";
import { SessionStore } from "../sessions/store";
import { hashDestination } from "../verifiers/email-code/issue";
import { EMAIL_CODE_PROVIDER } from "../verifiers/email-code/principal";

/** 対面での本人確認に使える書類の種類（書類番号や個人番号は扱わない） */
export const DOCUMENT_TYPES = [
  "mynumber_card",
  "drivers_license",
  "passport",
  "residence_card",
  "other",
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  mynumber_card: "マイナンバーカード",
  drivers_license: "運転免許証",
  passport: "パスポート",
  residence_card: "在留カード",
  other: "その他の公的書類",
};

export const isDocumentType = (value: string): value is DocumentType =>
  (DOCUMENT_TYPES as readonly string[]).includes(value);

/** 回復コードの既定の有効期限（秒）。24時間 */
export const RECOVERY_CODE_TTL_SECONDS = 24 * 60 * 60;

// 紛らわしい文字（0, 1, I, O）を除いた 32 文字（5 bit / 文字）
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_CHAR_COUNT = 20;

const nowSeconds = () => Math.floor(Date.now() / 1000);

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** 20文字（100 bit）の乱数コードを 4文字ごとのハイフン区切りで生成する */
export const generateRecoveryCode = (): string => {
  const bytes = new Uint8Array(CODE_CHAR_COUNT);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (let i = 0; i < CODE_CHAR_COUNT; i++) {
    raw += CODE_ALPHABET[bytes[i] & 31];
  }
  return raw.match(/.{1,4}/g)?.join("-") ?? raw;
};

/** 入力された回復コードを比較しやすい形にそろえる（空白とハイフンを除き、大文字にする） */
export const normalizeRecoveryCode = (code: string): string =>
  code.replace(/[\s-]+/g, "").toUpperCase();

const digestHex = async (
  algorithm: "SHA-384" | "SHA-256",
  code: string,
): Promise<string> => {
  const digest = await crypto.subtle.digest(
    algorithm,
    new TextEncoder().encode(normalizeRecoveryCode(code)),
  );
  return toHex(new Uint8Array(digest));
};

/**
 * 回復コードの SHA-384 ハッシュ（16進文字列、96文字）を作る。
 * CRYPTREC 暗号リスト（LS-0001-2026）の表２のハッシュに合わせる（#330）。
 */
export const hashRecoveryCode = (code: string): Promise<string> =>
  digestHex("SHA-384", code);

/**
 * SHA-384 に替える前（#330）の、回復コードの SHA-256 ハッシュ（16進文字列、64文字）。
 * 替える前に出した未使用のコードを、期限まで使えるようにするためだけに使う。新しい行には入れない。
 * 期限は発行のときに `ttlSeconds` で変えられるので、一律の時間では取り除かない。
 * 取り除けるのは、`code_hash` が 64 文字の行で、未使用で期限内のものがなくなった後
 * （`SELECT COUNT(*) FROM recovery_codes WHERE length(code_hash) = 64 AND consumed_at IS NULL AND expires_at > unixepoch()` が 0）。
 */
export const legacyHashRecoveryCode = (code: string): Promise<string> =>
  digestHex("SHA-256", code);

export type IssueRecoveryCodeInput = {
  sub: string;
  issuedBy: string;
  documentType: DocumentType;
  ttlSeconds?: number;
  now?: () => number;
  newId?: () => string;
  newCode?: () => string;
};

export type IssueRecoveryCodeResult = {
  id: string;
  code: string;
  expiresAt: number;
  documentType: DocumentType;
};

/**
 * 対面での本人確認の記録を付けて回復コードを発行する。
 * DB にはハッシュのみを保存し、平文のコードはこの戻り値で一度だけ返す。
 * 確認（recovery_verify）と発行（recovery_code_issue）を auth_events に残す。
 */
export const issueRecoveryCode = async (
  db: D1Database,
  input: IssueRecoveryCodeInput,
): Promise<IssueRecoveryCodeResult> => {
  const now = (input.now ?? nowSeconds)();
  const ttl = input.ttlSeconds ?? RECOVERY_CODE_TTL_SECONDS;
  const id = (input.newId ?? (() => crypto.randomUUID()))();
  const code = (input.newCode ?? generateRecoveryCode)();
  const codeHash = await hashRecoveryCode(code);
  const expiresAt = now + ttl;

  await db
    .prepare(
      "INSERT INTO recovery_codes (id, sub, code_hash, issued_by, document_type, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      id,
      input.sub,
      codeHash,
      input.issuedBy,
      input.documentType,
      expiresAt,
      now,
    )
    .run();

  await recordEvent(db, {
    type: "recovery_verify",
    principalId: input.sub,
    actorSub: input.issuedBy,
    documentType: input.documentType,
    service: "admin",
    result: "success",
    occurredAt: now,
  });

  await recordEvent(db, {
    type: "recovery_code_issue",
    principalId: input.sub,
    actorSub: input.issuedBy,
    documentType: input.documentType,
    service: "admin",
    result: "success",
    occurredAt: now,
  });

  return {
    id,
    code,
    expiresAt,
    documentType: input.documentType,
  };
};

export type UseRecoveryCodeInput = {
  code: string;
  newEmail: string;
  hashKey: string;
  service?: string;
  now?: () => number;
};

export type UseRecoveryCodeFailureReason =
  | "invalid_code"
  | "expired"
  | "consumed"
  | "email_already_in_use";

export type UseRecoveryCodeResult =
  | { ok: true; principalId: string; revokedSessions: number }
  | { ok: false; reason: UseRecoveryCodeFailureReason };

type RecoveryCodeRow = {
  id: string;
  sub: string;
  issued_by: string;
  document_type: string;
  expires_at: number;
  consumed_at: number | null;
};

/**
 * 回復コードを検証して使用済みにし、新しいメールアドレスを元の主体にひもづけ、
 * 元の主体の既存セッションをすべて失効させる。
 */
export const useRecoveryCode = async (
  db: D1Database,
  input: UseRecoveryCodeInput,
): Promise<UseRecoveryCodeResult> => {
  const now = (input.now ?? nowSeconds)();
  const service = input.service ?? "auth";
  const normalized = normalizeRecoveryCode(input.code);

  const recordFailure = async (
    row?: Pick<RecoveryCodeRow, "sub" | "issued_by" | "document_type">,
  ) => {
    await recordEvent(db, {
      type: "recovery_code_use",
      principalId: row?.sub,
      actorSub: row?.issued_by,
      documentType: row?.document_type,
      service,
      method: "email_code",
      result: "failure",
      occurredAt: now,
    });
  };

  if (normalized === "") {
    await recordFailure();
    return { ok: false, reason: "invalid_code" };
  }

  const row = await db
    .prepare(
      "SELECT id, sub, issued_by, document_type, expires_at, consumed_at FROM recovery_codes WHERE code_hash IN (?, ?)",
    )
    .bind(
      await hashRecoveryCode(normalized),
      await legacyHashRecoveryCode(normalized),
    )
    .first<RecoveryCodeRow>();

  if (!row) {
    await recordFailure();
    return { ok: false, reason: "invalid_code" };
  }

  if (row.consumed_at !== null) {
    await recordFailure(row);
    return { ok: false, reason: "consumed" };
  }

  if (row.expires_at <= now) {
    await recordFailure(row);
    return { ok: false, reason: "expired" };
  }

  const subject = await hashDestination(input.newEmail, input.hashKey);
  const existingIdentity = await db
    .prepare(
      "SELECT id, sub, disabled_at FROM identities WHERE provider = ? AND provider_subject = ?",
    )
    .bind(EMAIL_CODE_PROVIDER, subject)
    .first<{ id: string; sub: string; disabled_at: number | null }>();

  if (existingIdentity && existingIdentity.sub !== row.sub) {
    await recordFailure(row);
    return { ok: false, reason: "email_already_in_use" };
  }

  // 原子的更新で一度きりの使用を保証する
  const consumed = await db
    .prepare(
      "UPDATE recovery_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND expires_at > ?",
    )
    .bind(now, row.id, now)
    .run();

  if (consumed.meta.changes !== 1) {
    const current = await db
      .prepare("SELECT consumed_at FROM recovery_codes WHERE id = ?")
      .bind(row.id)
      .first<{ consumed_at: number | null }>();
    await recordFailure(row);
    return {
      ok: false,
      reason: current?.consumed_at != null ? "consumed" : "expired",
    };
  }

  if (existingIdentity) {
    if (existingIdentity.disabled_at !== null) {
      await db
        .prepare("UPDATE identities SET disabled_at = NULL WHERE id = ?")
        .bind(existingIdentity.id)
        .run();
    }
  } else {
    await link(db, row.sub, EMAIL_CODE_PROVIDER, subject, { now: () => now });
  }

  const revokedSessions = await new SessionStore(db, {
    now: () => now,
  }).revokeAllForPrincipal(row.sub);

  await recordEvent(db, {
    type: "recovery_code_use",
    principalId: row.sub,
    actorSub: row.issued_by,
    documentType: row.document_type,
    service,
    method: "email_code",
    result: "success",
    occurredAt: now,
  });

  return {
    ok: true,
    principalId: row.sub,
    revokedSessions,
  };
};
