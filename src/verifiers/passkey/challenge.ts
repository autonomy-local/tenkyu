/** チャレンジのバイト数。32バイト（256ビット）。WebAuthn の求める16バイト以上を満たす */
export const CHALLENGE_BYTES = 32;

/** チャレンジの有効期限（秒）。5分 */
export const CHALLENGE_TTL_SECONDS = 5 * 60;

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

/** Web Crypto の乱数で、推測できないチャレンジ（base64url）を作る。 */
export const generateChallenge = (): string => {
  const bytes = new Uint8Array(CHALLENGE_BYTES);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
};

/**
 * passkey_challenges に置くための、チャレンジの SHA-256 のハッシュ（16進）。
 * 256ビットの乱数は総当たりできないので、鍵のない SHA-256 で足りる（セッションの ID と同じ）。
 */
export const hashChallenge = async (challenge: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(challenge),
  );
  return toHex(new Uint8Array(digest));
};

export type ChallengeOptions = {
  db: D1Database;
  /** 今の時刻（UNIX エポック秒）。既定は Date.now() */
  now?: () => number;
};

export type IssueChallengeOptions = ChallengeOptions & {
  /** チャレンジを作る関数。既定は generateChallenge */
  newChallenge?: () => string;
};

export type IssuedChallenge = {
  /** ブラウザーに渡す平文のチャレンジ（base64url）。保存はしない */
  challenge: string;
  expiresAt: number;
};

const currentTime = (options: ChallengeOptions): number =>
  (options.now ?? (() => Math.floor(Date.now() / 1000)))();

/**
 * チャレンジを作り、ハッシュにして passkey_challenges に期限つきで置く。
 * 平文のチャレンジは返り値にだけ入れ、D1 とログには出さない。
 */
export const issueChallenge = async (
  options: IssueChallengeOptions,
): Promise<IssuedChallenge> => {
  const now = currentTime(options);
  const challenge = (options.newChallenge ?? generateChallenge)();
  const expiresAt = now + CHALLENGE_TTL_SECONDS;
  await options.db
    .prepare(
      "INSERT INTO passkey_challenges (challenge_hash, expires_at) VALUES (?, ?)",
    )
    .bind(await hashChallenge(challenge), expiresAt)
    .run();
  return { challenge, expiresAt };
};

export type ConsumeChallengeFailure =
  /** 発行していないチャレンジ */
  | "not_found"
  /** 期限が切れている */
  | "expired"
  /** 一度使われている */
  | "consumed";

export type ConsumeChallengeResult =
  | { ok: true }
  | { ok: false; reason: ConsumeChallengeFailure };

/**
 * チャレンジを一度だけ消費する。期限内で未使用のときだけ使用済みにして成功を返す。
 * 確かめと使用済みへの書き換えを1つの UPDATE で行い、同時に届いた2つの要求の両方が成功しないようにする。
 */
export const consumeChallenge = async (
  challenge: string,
  options: ChallengeOptions,
): Promise<ConsumeChallengeResult> => {
  const now = currentTime(options);
  const challengeHash = await hashChallenge(challenge);
  const result = await options.db
    .prepare(
      "UPDATE passkey_challenges SET consumed_at = ? WHERE challenge_hash = ? AND consumed_at IS NULL AND expires_at > ?",
    )
    .bind(now, challengeHash, now)
    .run();
  if (result.meta.changes > 0) return { ok: true };

  const row = await options.db
    .prepare(
      "SELECT expires_at, consumed_at FROM passkey_challenges WHERE challenge_hash = ?",
    )
    .bind(challengeHash)
    .first<{ expires_at: number; consumed_at: number | null }>();
  if (row === null) return { ok: false, reason: "not_found" };
  if (row.consumed_at !== null) return { ok: false, reason: "consumed" };
  return { ok: false, reason: "expired" };
};
