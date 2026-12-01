/**
 * パスキーでのログイン（検証とセッションの作成）。
 * ログインの選択肢を作り、認証器の署名を確かめて、署名の回数と最終利用時刻を更新し、セッションを発行する。
 */
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  type PublicKeyCredentialRequestOptionsJSON,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { findPrincipalId } from "../../identities/index";
import { type CreatedSession, SessionStore } from "../../sessions/store";
import {
  type ConsumeChallengeFailure,
  consumeChallenge,
  issueChallenge,
} from "./challenge";
import {
  challengeOf,
  DEFAULT_USER_VERIFICATION,
  fromBase64Url,
  PASSKEY_PROVIDER,
  type RelyingParty,
  type UserVerificationPolicy,
} from "./register";

/** セッションの絶対の有効期限（秒）。7日（src/routes/auth.ts と同じ） */
export const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export type AuthenticationOptionsInput = {
  db: D1Database;
  rp: Pick<RelyingParty, "id">;
  /** 主体の ID を指定すると、その主体の登録済みパスキーだけを allowCredentials に並べる */
  principalId?: string;
  /** 今の時刻（UNIX エポック秒）。既定は Date.now() */
  now?: () => number;
  userVerification?: UserVerificationPolicy;
  /** チャレンジを作る関数。テストで差し替える */
  newChallenge?: () => string;
};

/**
 * ログインの選択肢を作る。チャレンジは passkey_challenges に期限つきで置く（challenge.ts）。
 * principalId を渡したときは、その主体が登録したパスキーだけを allowCredentials に並べる。
 */
export const createAuthenticationOptions = async (
  input: AuthenticationOptionsInput,
): Promise<PublicKeyCredentialRequestOptionsJSON> => {
  const { challenge } = await issueChallenge({
    db: input.db,
    now: input.now,
    newChallenge: input.newChallenge,
  });

  let allowCredentials: { id: string }[] | undefined;
  if (input.principalId !== undefined) {
    const { results } = await input.db
      .prepare("SELECT credential_id FROM passkeys WHERE sub = ?")
      .bind(input.principalId)
      .all<{ credential_id: string }>();
    allowCredentials = results.map((row) => ({ id: row.credential_id }));
  }

  return generateAuthenticationOptions({
    rpID: input.rp.id,
    challenge: fromBase64Url(challenge),
    userVerification: input.userVerification ?? DEFAULT_USER_VERIFICATION,
    ...(allowCredentials !== undefined ? { allowCredentials } : {}),
  });
};

export type VerifyAuthenticationInput = {
  db: D1Database;
  rp: Pick<RelyingParty, "id" | "origins">;
  /** ログイン先のサービス識別子（sessions.service と auth_events.service） */
  service: string;
  /** ブラウザーから届いた navigator.credentials.get() の応答 */
  response: AuthenticationResponseJSON;
  /** 今の時刻（UNIX エポック秒）。既定は Date.now() */
  now?: () => number;
  userVerification?: UserVerificationPolicy;
  /** セッションの有効期限（秒）。既定は 7 日 */
  ttlSeconds?: number;
};

export type VerifyAuthenticationFailure =
  /** 応答の形が読めない */
  | "invalid_response"
  /** チャレンジを使えない（発行していない・期限切れ・使用済み） */
  | `challenge_${ConsumeChallengeFailure}`
  /** 資格情報がない・無効化されている・オリジン・RP ID・署名・署名回数・利用者の確かめに通らない */
  | "verification_failed";

export type VerifyAuthenticationResult =
  | {
      ok: true;
      principalId: string;
      passkeyId: string;
      credentialId: string;
      session: CreatedSession;
    }
  | { ok: false; reason: VerifyAuthenticationFailure };

type PasskeyRow = {
  id: string;
  sub: string;
  credential_id: string;
  public_key: ArrayBuffer | Uint8Array | number[];
  sign_count: number;
};

/**
 * 認証器の応答を確かめ、通ったら passkeys の sign_count と last_used_at を更新し、セッションを作る。
 * チャレンジは確かめの前に一度だけ消費する。確かめに落ちても、そのチャレンジは二度と使えない。
 */
export const verifyAuthentication = async (
  input: VerifyAuthenticationInput,
): Promise<VerifyAuthenticationResult> => {
  const now = (input.now ?? (() => Math.floor(Date.now() / 1000)))();
  const challenge = challengeOf(input.response);
  if (challenge === null) return { ok: false, reason: "invalid_response" };

  const consumed = await consumeChallenge(challenge, {
    db: input.db,
    now: () => now,
  });
  if (!consumed.ok)
    return { ok: false, reason: `challenge_${consumed.reason}` };

  const row = await input.db
    .prepare(
      "SELECT id, sub, credential_id, public_key, sign_count FROM passkeys WHERE credential_id = ?",
    )
    .bind(input.response.id)
    .first<PasskeyRow>();
  if (row === null) return { ok: false, reason: "verification_failed" };

  const principalId = await findPrincipalId(
    input.db,
    PASSKEY_PROVIDER,
    row.credential_id,
  );
  if (principalId === null || principalId !== row.sub)
    return { ok: false, reason: "verification_failed" };

  const userVerification = input.userVerification ?? DEFAULT_USER_VERIFICATION;
  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: challenge,
      expectedOrigin: input.rp.origins,
      expectedRPID: input.rp.id,
      requireUserVerification: userVerification === "required",
      credential: {
        id: row.credential_id,
        publicKey: new Uint8Array(row.public_key),
        counter: row.sign_count,
      },
    });
  } catch {
    // 理由（どの確かめに落ちたか）は利用者に返さない
    return { ok: false, reason: "verification_failed" };
  }
  if (!verification.verified)
    return { ok: false, reason: "verification_failed" };

  await input.db
    .prepare(
      "UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?",
    )
    .bind(verification.authenticationInfo.newCounter, now, row.id)
    .run();

  const session = await new SessionStore(input.db, {
    now: () => now,
  }).create({
    sub: principalId,
    service: input.service,
    amr: PASSKEY_PROVIDER,
    authTime: now,
    ttlSeconds: input.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS,
  });

  return {
    ok: true,
    principalId,
    passkeyId: row.id,
    credentialId: row.credential_id,
    session,
  };
};
