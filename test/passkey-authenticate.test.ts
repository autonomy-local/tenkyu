import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { disable } from "../src/identities";
import { SessionStore } from "../src/sessions/store";
import {
  createAuthenticationOptions,
  DEFAULT_SESSION_TTL_SECONDS,
  verifyAuthentication,
} from "../src/verifiers/passkey/authenticate";
import { hashChallenge } from "../src/verifiers/passkey/challenge";
import {
  createRegistrationOptions,
  type RelyingParty,
  verifyRegistration,
} from "../src/verifiers/passkey/register";
import { createFakeAuthenticator } from "./fakes/authenticator";

const rp: RelyingParty = {
  id: "tenkyu.example.jp",
  name: "Tenkyu",
  origins: ["https://tenkyu.example.jp"],
};
const origin = "https://tenkyu.example.jp";
const service = "engawa";
const principalId = "principal-passkey";

let now = 1_700_000_000;
const base = () => ({ db: env.DB, rp, now: () => now });

const registerWith = async (
  authenticator: Awaited<ReturnType<typeof createFakeAuthenticator>>,
  sub = principalId,
) => {
  const opts = await createRegistrationOptions({
    ...base(),
    principalId: sub,
    userName: "やまだ",
  });
  const response = await authenticator.register({
    challenge: opts.challenge,
    origin,
    rpId: rp.id,
  });
  const result = await verifyRegistration({
    ...base(),
    principalId: sub,
    response,
    name: "PC",
  });
  if (!result.ok) throw new Error(`登録に失敗: ${result.reason}`);
  return result;
};

const sessionCount = async () => {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM sessions",
  ).first<{ count: number }>();
  return row?.count ?? 0;
};

beforeEach(async () => {
  now = 1_700_000_000;
  await env.DB.prepare("DELETE FROM passkey_challenges").run();
  await env.DB.prepare("DELETE FROM passkeys").run();
  await env.DB.prepare("DELETE FROM identities").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM auth_events").run();
});

describe("createAuthenticationOptions", () => {
  it("発行したチャレンジを選択肢に入れ、RP ID と利用者の確かめの求めを載せる", async () => {
    const opts = await createAuthenticationOptions(base());
    expect(opts.rpId).toBe(rp.id);
    expect(opts.userVerification).toBe("required");
    expect(opts.allowCredentials).toBeUndefined();
    const row = await env.DB.prepare(
      "SELECT expires_at FROM passkey_challenges WHERE challenge_hash = ?",
    )
      .bind(await hashChallenge(opts.challenge))
      .first();
    expect(row).not.toBeNull();
  });

  it("principalId を渡したときは、その主体のパスキーだけを allowCredentials に並べる", async () => {
    const own = await createFakeAuthenticator();
    const other = await createFakeAuthenticator();
    await registerWith(own, principalId);
    await registerWith(other, "other-principal");

    const opts = await createAuthenticationOptions({ ...base(), principalId });
    expect(opts.allowCredentials?.map((c) => c.id)).toEqual([own.credentialId]);
  });
});

describe("verifyAuthentication", () => {
  it("仮の認証器で登録→ログインが通り、署名回数・最終利用時刻の更新とセッション作成を行う", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    now += 30;
    const opts = await createAuthenticationOptions(base());
    const response = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
      userHandle: principalId,
    });
    const result = await verifyAuthentication({
      ...base(),
      service,
      response,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.principalId).toBe(principalId);
    expect(result.credentialId).toBe(authenticator.credentialId);
    expect(result.session.expiresAt).toBe(now + DEFAULT_SESSION_TTL_SECONDS);

    const passkey = await env.DB.prepare(
      "SELECT sign_count, last_used_at FROM passkeys WHERE credential_id = ?",
    )
      .bind(authenticator.credentialId)
      .first<{ sign_count: number; last_used_at: number | null }>();
    expect(passkey).toEqual({ sign_count: 1, last_used_at: now });

    const verified = await new SessionStore(env.DB, {
      now: () => now,
    }).verify(result.session.token, service);
    expect(verified).toMatchObject({
      valid: true,
      sub: principalId,
      service,
      amr: "passkey",
      auth_time: now,
    });

    // 2回目のログインでも sign_count が増える
    now += 60;
    const secondOpts = await createAuthenticationOptions(base());
    const secondResponse = await authenticator.authenticate({
      challenge: secondOpts.challenge,
      origin,
      rpId: rp.id,
    });
    const second = await verifyAuthentication({
      ...base(),
      service,
      response: secondResponse,
    });
    expect(second.ok).toBe(true);
    const updated = await env.DB.prepare(
      "SELECT sign_count, last_used_at FROM passkeys WHERE credential_id = ?",
    )
      .bind(authenticator.credentialId)
      .first<{ sign_count: number; last_used_at: number | null }>();
    expect(updated).toEqual({ sign_count: 2, last_used_at: now });
  });

  it("使い回したチャレンジでのログインは失敗する", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const opts = await createAuthenticationOptions(base());
    const first = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    expect(
      (await verifyAuthentication({ ...base(), service, response: first })).ok,
    ).toBe(true);

    const second = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    expect(
      await verifyAuthentication({ ...base(), service, response: second }),
    ).toEqual({ ok: false, reason: "challenge_consumed" });
    expect(await sessionCount()).toBe(1);
  });

  it("確かめに落ちたチャレンジも、もう使えない", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const opts = await createAuthenticationOptions(base());
    const bad = await authenticator.authenticate({
      challenge: opts.challenge,
      origin: "https://evil.example.com",
      rpId: rp.id,
    });
    await verifyAuthentication({ ...base(), service, response: bad });

    const good = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    expect(
      await verifyAuthentication({ ...base(), service, response: good }),
    ).toEqual({ ok: false, reason: "challenge_consumed" });
    expect(await sessionCount()).toBe(0);
  });

  it("発行していないチャレンジ、期限切れのチャレンジでのログインは失敗する", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const unknown = await authenticator.authenticate({
      challenge: "A".repeat(43),
      origin,
      rpId: rp.id,
    });
    expect(
      await verifyAuthentication({ ...base(), service, response: unknown }),
    ).toEqual({ ok: false, reason: "challenge_not_found" });

    const opts = await createAuthenticationOptions(base());
    const late = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    now += 10 * 60;
    expect(
      await verifyAuthentication({ ...base(), service, response: late }),
    ).toEqual({ ok: false, reason: "challenge_expired" });
    expect(await sessionCount()).toBe(0);
  });

  it("違うオリジンでのログインは失敗し、署名回数もセッションも作られない", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const opts = await createAuthenticationOptions(base());
    const response = await authenticator.authenticate({
      challenge: opts.challenge,
      origin: "https://evil.example.com",
      rpId: rp.id,
    });

    expect(
      await verifyAuthentication({ ...base(), service, response }),
    ).toEqual({ ok: false, reason: "verification_failed" });
    expect(await sessionCount()).toBe(0);
    const passkey = await env.DB.prepare(
      "SELECT sign_count, last_used_at FROM passkeys WHERE credential_id = ?",
    )
      .bind(authenticator.credentialId)
      .first<{ sign_count: number; last_used_at: number | null }>();
    expect(passkey).toEqual({ sign_count: 0, last_used_at: null });
  });

  it("違う RP ID でのログインは失敗する", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const opts = await createAuthenticationOptions(base());
    const response = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: "evil.example.com",
    });

    expect(
      await verifyAuthentication({ ...base(), service, response }),
    ).toEqual({ ok: false, reason: "verification_failed" });
    expect(await sessionCount()).toBe(0);
  });

  it("違う公開鍵（別の鍵で作った署名）でのログインは失敗する", async () => {
    const registered = await createFakeAuthenticator();
    const attacker = await createFakeAuthenticator();
    await registerWith(registered);

    const opts = await createAuthenticationOptions(base());
    const forged = await attacker.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
      credentialId: registered.credentialId,
    });

    expect(
      await verifyAuthentication({ ...base(), service, response: forged }),
    ).toEqual({ ok: false, reason: "verification_failed" });
    expect(await sessionCount()).toBe(0);
  });

  it("未登録の資格情報でのログインは失敗する", async () => {
    const unregistered = await createFakeAuthenticator();
    const opts = await createAuthenticationOptions(base());
    const response = await unregistered.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });

    expect(
      await verifyAuthentication({ ...base(), service, response }),
    ).toEqual({ ok: false, reason: "verification_failed" });
    expect(await sessionCount()).toBe(0);
  });

  it("無効化された identity のパスキーではログインできない", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const identity = await env.DB.prepare(
      "SELECT id FROM identities WHERE provider_subject = ?",
    )
      .bind(authenticator.credentialId)
      .first<{ id: string }>();
    if (!identity) throw new Error("identity が見つからない");
    await disable(env.DB, identity.id, { now: () => now });

    const opts = await createAuthenticationOptions(base());
    const response = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    expect(
      await verifyAuthentication({ ...base(), service, response }),
    ).toEqual({ ok: false, reason: "verification_failed" });
    expect(await sessionCount()).toBe(0);
  });

  it("署名の回数が前回以下の応答は失敗する", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const firstOpts = await createAuthenticationOptions(base());
    const first = await authenticator.authenticate({
      challenge: firstOpts.challenge,
      origin,
      rpId: rp.id,
      signCount: 5,
    });
    expect(
      (await verifyAuthentication({ ...base(), service, response: first })).ok,
    ).toBe(true);

    const replayOpts = await createAuthenticationOptions(base());
    const replay = await authenticator.authenticate({
      challenge: replayOpts.challenge,
      origin,
      rpId: rp.id,
      signCount: 5,
    });
    expect(
      await verifyAuthentication({ ...base(), service, response: replay }),
    ).toEqual({ ok: false, reason: "verification_failed" });
    expect(await sessionCount()).toBe(1);
  });

  it("利用者を確かめていない応答は、既定（required）では通らない", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const opts = await createAuthenticationOptions(base());
    const response = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
      userVerified: false,
    });
    expect(
      await verifyAuthentication({ ...base(), service, response }),
    ).toEqual({ ok: false, reason: "verification_failed" });
    expect(await sessionCount()).toBe(0);
  });

  it("clientDataJSON が読めない応答は invalid_response", async () => {
    const authenticator = await createFakeAuthenticator();
    await registerWith(authenticator);

    const opts = await createAuthenticationOptions(base());
    const response = await authenticator.authenticate({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    response.response.clientDataJSON = "!!!";
    expect(
      await verifyAuthentication({ ...base(), service, response }),
    ).toEqual({ ok: false, reason: "invalid_response" });
  });
});
