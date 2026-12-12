/** フォームの隠し項目に入れる、途中の状態の ID の名前 */
export const PENDING_LOGIN_FIELD_NAME = "pending_login_id";

/** 乱数 ID のバイト数。32 バイト（256 ビット） */
export const PENDING_LOGIN_ID_BYTES = 32;

/**
 * 戻り先の長さの上限（文字数）。sanitizeReturnTo の値は ASCII なので、バイト数と同じ。
 * 超える戻り先は `/` に置き換える
 */
export const MAX_RETURN_TO_LENGTH = 2048;

export type PendingLogin = {
  id: string;
  /** コードを送った宛先の鍵つきハッシュ（email_codes.destination_hash と同じ値） */
  destinationHash: string;
  /** ログインのあとの戻り先（sanitizeReturnTo を通した値） */
  returnTo: string;
  /** 有効期限（UNIX エポック秒） */
  expiresAt: number;
};

type PendingLoginRow = {
  id: string;
  destination_hash: string;
  return_to: string;
  expires_at: number;
  consumed_at: number | null;
};

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

/** Web Crypto の乱数で、推測できない途中の状態の ID（base64url）を作る */
export const generatePendingLoginId = (): string => {
  const bytes = new Uint8Array(PENDING_LOGIN_ID_BYTES);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
};

/** 途中の状態を D1 に作る。期限はコードの有効期限にそろえる */
export const createPendingLogin = async (
  db: D1Database,
  input: {
    destinationHash: string;
    returnTo: string;
    now: number;
    ttlSeconds: number;
  },
): Promise<{ id: string; expiresAt: number }> => {
  const id = generatePendingLoginId();
  const returnTo =
    input.returnTo.length > MAX_RETURN_TO_LENGTH ? "/" : input.returnTo;
  const expiresAt = input.now + input.ttlSeconds;

  await db
    .prepare(
      "INSERT INTO pending_logins (id, destination_hash, return_to, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(id, input.destinationHash, returnTo, expiresAt, input.now)
    .run();

  return { id, expiresAt };
};

/** D1 から途中の状態を読む。ない・使い終わった・期限を過ぎているときは null */
export const readPendingLogin = async (
  db: D1Database,
  id: string,
  now: number,
): Promise<PendingLogin | null> => {
  if (!id) return null;
  const row = await db
    .prepare(
      "SELECT id, destination_hash, return_to, expires_at, consumed_at FROM pending_logins WHERE id = ?",
    )
    .bind(id)
    .first<PendingLoginRow>();
  if (!row) return null;
  if (row.consumed_at !== null) return null;
  if (row.expires_at <= now) return null;
  return {
    id: row.id,
    destinationHash: row.destination_hash,
    returnTo: row.return_to,
    expiresAt: row.expires_at,
  };
};

/** 途中の状態を使用済みにする。未使用かつ期限内の行を書き換えられたときだけ true */
export const consumePendingLogin = async (
  db: D1Database,
  id: string,
  now: number,
): Promise<boolean> => {
  if (!id) return false;
  const result = await db
    .prepare(
      "UPDATE pending_logins SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND expires_at > ?",
    )
    .bind(now, id, now)
    .run();
  return (result.meta?.changes ?? 0) > 0;
};
