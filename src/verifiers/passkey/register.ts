/**
 * パスキーの登録（ログイン済みの利用者が、端末のパスキーを足す）。
 * 登録の選択肢を作り、認証器の応答を確かめて、公開鍵を passkeys に、識別子を identities に置く。
 * 利用者がログイン済みかどうかの確かめ（セッション）は、呼び出す側で済ませてから principalId を渡す。
 */
import {
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { recordEvent } from "../../events/record";
import { link } from "../../identities/index";
import {
  type ConsumeChallengeFailure,
  consumeChallenge,
  issueChallenge,
} from "./challenge";

/** identities の provider に入れる、パスキーの手段の名前 */
export const PASSKEY_PROVIDER = "passkey";

/** 依拠する側（Relying Party）。WebAuthn の rp.id と、受け入れるオリジン */
export type RelyingParty = {
  /** RP ID（例: "tenkyu.example.jp"）。認証器が鍵をひもづけるドメイン */
  id: string;
  /** 認証器が利用者に見せる名前 */
  name: string;
  /** 受け入れるオリジン（例: "https://tenkyu.example.jp"）。ここにないオリジンからの応答は通さない */
  origins: string[];
};

/**
 * 利用者の確かめ（生体認証や PIN）の求め方。
 * required：確かめた応答だけを通す。preferred：求めはするが、確かめていない応答も通す。
 */
export type UserVerificationPolicy = "required" | "preferred";

/** 既定は required。パスキーは端末の生体認証や PIN と組で使うものとして扱う */
export const DEFAULT_USER_VERIFICATION: UserVerificationPolicy = "required";

type BaseOptions = {
  db: D1Database;
  rp: RelyingParty;
  /** 今の時刻（UNIX エポック秒）。既定は Date.now() */
  now?: () => number;
  userVerification?: UserVerificationPolicy;
};

export type RegistrationOptionsInput = BaseOptions & {
  /** ログイン済みの主体の ID */
  principalId: string;
  /** 認証器が見せる利用者の名前（例: 表示名）。秘密の値は入れない */
  userName: string;
  /** チャレンジを作る関数。テストで差し替える */
  newChallenge?: () => string;
};

export const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> => {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

/**
 * 登録の選択肢を作る。チャレンジは passkey_challenges に期限つきで置き（challenge.ts）、
 * 主体がすでに登録したパスキーは excludeCredentials に並べて、同じ認証器での二重の登録を避ける。
 */
export const createRegistrationOptions = async (
  input: RegistrationOptionsInput,
): Promise<PublicKeyCredentialCreationOptionsJSON> => {
  const { challenge } = await issueChallenge({
    db: input.db,
    now: input.now,
    newChallenge: input.newChallenge,
  });
  const { results } = await input.db
    .prepare("SELECT credential_id FROM passkeys WHERE sub = ?")
    .bind(input.principalId)
    .all<{ credential_id: string }>();

  return generateRegistrationOptions({
    rpName: input.rp.name,
    rpID: input.rp.id,
    userName: input.userName,
    // 認証器に置く利用者の ID。ログイン（次-1d）で userHandle から主体を引くために主体の ID を使う
    userID: new TextEncoder().encode(input.principalId),
    // challenge.ts の base64url をバイト列に戻して渡す。選択肢の challenge は発行した値と同じ文字列になる
    challenge: fromBase64Url(challenge),
    attestationType: "none",
    excludeCredentials: results.map((row) => ({ id: row.credential_id })),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: input.userVerification ?? DEFAULT_USER_VERIFICATION,
    },
  });
};

export type VerifyRegistrationInput = BaseOptions & {
  /** ログイン済みの主体の ID */
  principalId: string;
  /** ブラウザーから届いた navigator.credentials.create() の応答 */
  response: RegistrationResponseJSON;
  /** 利用者が付けた名前（例: 「仕事の PC」） */
  name: string;
  /** passkeys と identities の行の ID を作る関数。テストで差し替える */
  newId?: () => string;
  /** 操作元のサービス識別子（auth_events.service）。渡されたときだけ auth_events に残す */
  service?: string;
};

export type VerifyRegistrationFailure =
  /** 応答の形が読めない */
  | "invalid_response"
  /** チャレンジを使えない（発行していない・期限切れ・使用済み） */
  | `challenge_${ConsumeChallengeFailure}`
  /** オリジン・RP ID・署名・利用者の確かめなど、WebAuthn の確かめに通らない */
  | "verification_failed"
  /** 同じ資格情報がすでに登録されている */
  | "already_registered";

export type VerifyRegistrationResult =
  | { ok: true; passkeyId: string; credentialId: string }
  | { ok: false; reason: VerifyRegistrationFailure };

/** clientDataJSON からチャレンジを取り出す。読めなければ null */
export const challengeOf = (response: {
  response: { clientDataJSON: string };
}): string | null => {
  try {
    const clientData: unknown = JSON.parse(
      new TextDecoder().decode(fromBase64Url(response.response.clientDataJSON)),
    );
    if (
      typeof clientData === "object" &&
      clientData !== null &&
      "challenge" in clientData &&
      typeof clientData.challenge === "string"
    )
      return clientData.challenge;
  } catch {
    // 下で null を返す
  }
  return null;
};

/**
 * 認証器の応答を確かめ、通ったら公開鍵を passkeys に、識別子（credential ID）を identities に置く。
 * チャレンジは確かめの前に一度だけ消費する。確かめに落ちても、そのチャレンジは二度と使えない。
 */
export const verifyRegistration = async (
  input: VerifyRegistrationInput,
): Promise<VerifyRegistrationResult> => {
  const now = (input.now ?? (() => Math.floor(Date.now() / 1000)))();
  const record = async (result: "success" | "failure") => {
    if (input.service === undefined) return;
    await recordEvent(input.db, {
      type: "code_verify",
      principalId: input.principalId,
      service: input.service,
      method: PASSKEY_PROVIDER,
      result,
      occurredAt: now,
    });
  };
  const fail = async (
    reason: VerifyRegistrationFailure,
  ): Promise<VerifyRegistrationResult> => {
    await record("failure");
    return { ok: false, reason };
  };

  const challenge = challengeOf(input.response);
  if (challenge === null) return fail("invalid_response");

  const consumed = await consumeChallenge(challenge, {
    db: input.db,
    now: () => now,
  });
  if (!consumed.ok) return fail(`challenge_${consumed.reason}`);

  const userVerification = input.userVerification ?? DEFAULT_USER_VERIFICATION;
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: challenge,
      expectedOrigin: input.rp.origins,
      expectedRPID: input.rp.id,
      requireUserVerification: userVerification === "required",
    });
  } catch {
    // 理由（どの確かめに落ちたか）は利用者に返さない
    return fail("verification_failed");
  }
  if (!verification.verified) return fail("verification_failed");

  const { credential } = verification.registrationInfo;
  const newId = input.newId ?? (() => crypto.randomUUID());

  // identities の一意制約（provider, provider_subject）で、同じ資格情報の二重の登録を止める
  const linked = await link(
    input.db,
    input.principalId,
    PASSKEY_PROVIDER,
    credential.id,
    { now: () => now, newId },
  );
  if (!linked.ok) return fail("already_registered");

  const passkeyId = newId();
  await input.db
    .prepare(
      "INSERT INTO passkeys (id, sub, credential_id, public_key, sign_count, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      passkeyId,
      input.principalId,
      credential.id,
      credential.publicKey,
      credential.counter,
      input.name,
      now,
    )
    .run();
  await record("success");
  return { ok: true, passkeyId, credentialId: credential.id };
};
