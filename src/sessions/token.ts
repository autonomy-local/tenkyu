/** セッションの ID のバイト数。32バイト（256ビット）。 */
export const SESSION_ID_BYTES = 32;

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Web Crypto の乱数で、推測できないセッションの ID（base64url）を作る。 */
export const generateSessionId = (): string => {
  const bytes = new Uint8Array(SESSION_ID_BYTES);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
};

const digestHex = async (
  algorithm: "SHA-384" | "SHA-256",
  input: string,
): Promise<string> => {
  const digest = await crypto.subtle.digest(
    algorithm,
    new TextEncoder().encode(input),
  );
  return toHex(new Uint8Array(digest));
};

/**
 * D1 に置くための、セッションの ID の SHA-384 のハッシュ（16進、96文字）。
 * CRYPTREC 暗号リスト（LS-0001-2026）の表２のハッシュに合わせる（#330）。
 */
export const hashSessionId = (sessionId: string): Promise<string> =>
  digestHex("SHA-384", sessionId);

/**
 * SHA-384 に替える前（#330）の、SHA-256 のハッシュ（16進、64文字）。
 * 替える前に作ったセッションを、期限まで引けるようにするためだけに使う。新しい行には入れない。
 * 取り除けるのは、`id` が 64 文字の行で、失効しておらず期限内のものがなくなった後
 * （`SELECT COUNT(*) FROM sessions WHERE length(id) = 64 AND revoked_at IS NULL AND expires_at > unixepoch()` が 0）。
 * 既定の期限（`SESSION_TTL_SECONDS`、7 日）なら、デプロイから 7 日後。
 */
export const legacyHashSessionId = (sessionId: string): Promise<string> =>
  digestHex("SHA-256", sessionId);

/** 引き当てに使うハッシュ。今の方式（SHA-384）と、替える前の方式（SHA-256）の順。 */
export const sessionIdLookupHashes = async (
  sessionId: string,
): Promise<[string, string]> => [
  await hashSessionId(sessionId),
  await legacyHashSessionId(sessionId),
];
