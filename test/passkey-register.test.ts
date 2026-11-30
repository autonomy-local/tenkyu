import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { findPrincipalId } from "../src/identities";
import { hashChallenge } from "../src/verifiers/passkey/challenge";
import {
  createRegistrationOptions,
  PASSKEY_PROVIDER,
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
const principalId = "principal-passkey";

let now = 1_700_000_000;
const base = () => ({ db: env.DB, rp, now: () => now });

const options = () =>
  createRegistrationOptions({ ...base(), principalId, userName: "やまだ" });

const passkeyRows = () =>
  env.DB.prepare(
    "SELECT sub, credential_id, sign_count, name, created_at FROM passkeys",
  ).all();

beforeEach(async () => {
  now = 1_700_000_000;
  await env.DB.prepare("DELETE FROM passkey_challenges").run();
  await env.DB.prepare("DELETE FROM passkeys").run();
  await env.DB.prepare("DELETE FROM identities").run();
});

describe("createRegistrationOptions", () => {
  it("発行したチャレンジを選択肢に入れ、RP と利用者の確かめの求めを載せる", async () => {
    const opts = await options();
    expect(opts.rp).toEqual({ id: rp.id, name: rp.name });
    expect(opts.authenticatorSelection?.userVerification).toBe("required");
    expect(opts.attestation).toBe("none");
    const row = await env.DB.prepare(
      "SELECT expires_at FROM passkey_challenges WHERE challenge_hash = ?",
    )
      .bind(await hashChallenge(opts.challenge))
      .first();
    expect(row).not.toBeNull();
  });

  it("登録済みのパスキーを excludeCredentials に並べる", async () => {
    const authenticator = await createFakeAuthenticator();
    const opts = await options();
    const response = await authenticator.register({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    await verifyRegistration({ ...base(), principalId, response, name: "PC" });

    const next = await options();
    expect(next.excludeCredentials?.map((c) => c.id)).toEqual([
      authenticator.credentialId,
    ]);
  });
});

describe("verifyRegistration", () => {
  it("仮の認証器の応答で登録が通り、passkeys と identities に行が入る", async () => {
    const authenticator = await createFakeAuthenticator();
    const opts = await options();
    const response = await authenticator.register({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    now += 10;

    const result = await verifyRegistration({
      ...base(),
      principalId,
      response,
      name: "仕事の PC",
    });

    expect(result).toMatchObject({
      ok: true,
      credentialId: authenticator.credentialId,
    });
    expect((await passkeyRows()).results).toEqual([
      {
        sub: principalId,
        credential_id: authenticator.credentialId,
        sign_count: 0,
        name: "仕事の PC",
        created_at: now,
      },
    ]);
    expect(
      await findPrincipalId(
        env.DB,
        PASSKEY_PROVIDER,
        authenticator.credentialId,
      ),
    ).toBe(principalId);
  });

  it("違うオリジンからの応答は通らず、何も保存しない", async () => {
    const authenticator = await createFakeAuthenticator();
    const opts = await options();
    const response = await authenticator.register({
      challenge: opts.challenge,
      origin: "https://evil.example.com",
      rpId: rp.id,
    });

    const result = await verifyRegistration({
      ...base(),
      principalId,
      response,
      name: "PC",
    });

    expect(result).toEqual({ ok: false, reason: "verification_failed" });
    expect((await passkeyRows()).results).toEqual([]);
    expect(
      await findPrincipalId(
        env.DB,
        PASSKEY_PROVIDER,
        authenticator.credentialId,
      ),
    ).toBeNull();
  });

  it("違う RP ID の認証器の応答は通らない", async () => {
    const authenticator = await createFakeAuthenticator();
    const opts = await options();
    const response = await authenticator.register({
      challenge: opts.challenge,
      origin,
      rpId: "evil.example.com",
    });

    expect(
      await verifyRegistration({
        ...base(),
        principalId,
        response,
        name: "PC",
      }),
    ).toEqual({ ok: false, reason: "verification_failed" });
  });

  it("使い回したチャレンジでの登録は失敗する", async () => {
    const opts = await options();
    const first = await createFakeAuthenticator();
    const firstResponse = await first.register({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    expect(
      (
        await verifyRegistration({
          ...base(),
          principalId,
          response: firstResponse,
          name: "1台目",
        })
      ).ok,
    ).toBe(true);

    // 同じチャレンジで、別の認証器の応答を送る
    const second = await createFakeAuthenticator();
    const secondResponse = await second.register({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    expect(
      await verifyRegistration({
        ...base(),
        principalId,
        response: secondResponse,
        name: "2台目",
      }),
    ).toEqual({ ok: false, reason: "challenge_consumed" });
    expect((await passkeyRows()).results).toHaveLength(1);
  });

  it("確かめに落ちたチャレンジも、もう使えない", async () => {
    const authenticator = await createFakeAuthenticator();
    const opts = await options();
    const bad = await authenticator.register({
      challenge: opts.challenge,
      origin: "https://evil.example.com",
      rpId: rp.id,
    });
    await verifyRegistration({
      ...base(),
      principalId,
      response: bad,
      name: "PC",
    });

    const good = await authenticator.register({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    expect(
      await verifyRegistration({
        ...base(),
        principalId,
        response: good,
        name: "PC",
      }),
    ).toEqual({ ok: false, reason: "challenge_consumed" });
  });

  it("発行していないチャレンジ、期限切れのチャレンジは通らない", async () => {
    const authenticator = await createFakeAuthenticator();
    const unknown = await authenticator.register({
      challenge: "A".repeat(43),
      origin,
      rpId: rp.id,
    });
    expect(
      await verifyRegistration({
        ...base(),
        principalId,
        response: unknown,
        name: "PC",
      }),
    ).toEqual({ ok: false, reason: "challenge_not_found" });

    const opts = await options();
    const late = await authenticator.register({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    now += 10 * 60;
    expect(
      await verifyRegistration({
        ...base(),
        principalId,
        response: late,
        name: "PC",
      }),
    ).toEqual({ ok: false, reason: "challenge_expired" });
  });

  it("利用者を確かめていない応答は、既定（required）では通らない", async () => {
    const authenticator = await createFakeAuthenticator();
    const opts = await options();
    const response = await authenticator.register({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
      userVerified: false,
    });
    expect(
      await verifyRegistration({
        ...base(),
        principalId,
        response,
        name: "PC",
      }),
    ).toEqual({ ok: false, reason: "verification_failed" });
  });

  it("同じ資格情報を二度登録しようとすると already_registered", async () => {
    const authenticator = await createFakeAuthenticator();
    for (const expected of [true, false]) {
      const opts = await options();
      const response = await authenticator.register({
        challenge: opts.challenge,
        origin,
        rpId: rp.id,
      });
      const result = await verifyRegistration({
        ...base(),
        principalId,
        response,
        name: "PC",
      });
      if (expected) expect(result.ok).toBe(true);
      else expect(result).toEqual({ ok: false, reason: "already_registered" });
    }
    expect((await passkeyRows()).results).toHaveLength(1);
  });

  it("clientDataJSON が読めない応答は invalid_response", async () => {
    const authenticator = await createFakeAuthenticator();
    const opts = await options();
    const response = await authenticator.register({
      challenge: opts.challenge,
      origin,
      rpId: rp.id,
    });
    response.response.clientDataJSON = "!!!";
    expect(
      await verifyRegistration({
        ...base(),
        principalId,
        response,
        name: "PC",
      }),
    ).toEqual({ ok: false, reason: "invalid_response" });
  });
});
