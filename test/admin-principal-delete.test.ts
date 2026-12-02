import { env } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import { adminHostOnly } from "../src/admin/host";
import {
  principalDeleteRoutes,
  principalSearchRoutes,
} from "../src/admin/principals";
import { recordEvent } from "../src/events/record";
import { findPrincipalId, link } from "../src/identities/index";
import { MemoryMailSender } from "../src/mail/memory";
import { SessionStore } from "../src/sessions/store";
import { hashCode } from "../src/verifiers/email-code/code";
import { issueCode } from "../src/verifiers/email-code/issue";
import {
  createAuthenticationOptions,
  verifyAuthentication,
} from "../src/verifiers/passkey/authenticate";
import {
  createRegistrationOptions,
  type RelyingParty,
  verifyRegistration,
} from "../src/verifiers/passkey/register";
import { createFakeAuthenticator } from "./fakes/authenticator";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const ADMIN_HOST = "admin.tenkyu.example";
const HASH_KEY = "test-hash-key";
const NOW = 1_700_000_000;

const RP: RelyingParty = {
  id: "tenkyu.example.jp",
  name: "Tenkyu",
  origins: ["https://tenkyu.example.jp"],
};
const ORIGIN = "https://tenkyu.example.jp";

let token: string;
let foreignToken: string;
let app: Hono;

beforeAll(async () => {
  const keys = await generateKeyPair("RS256", { extractable: true });
  const other = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "access-1" };
  const sign = (key: CryptoKey) =>
    new SignJWT({ email: "operator@example.org" })
      .setProtectedHeader({ alg: "RS256", kid: "access-1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setSubject("operator-1")
      .setIssuedAt(NOW)
      .setExpirationTime(NOW + 600)
      .sign(key);
  token = await sign(keys.privateKey);
  foreignToken = await sign(other.privateKey);

  // 本番と同じく、ホスト名と JWT の確かめを前に付けて載せる
  app = new Hono();
  app.use(
    "/admin/api/*",
    adminHostOnly(),
    accessAuth({
      teamDomain: TEAM,
      aud: AUD,
      getKey: createLocalJWKSet({ keys: [jwk] }),
      now: () => NOW * 1000,
    }),
  );
  app.route("/admin/api", principalSearchRoutes({ hashKey: HASH_KEY }));
  app.route("/admin/api", principalDeleteRoutes({ now: () => NOW + 10 }));
});

const del = (sub: string, jwt = token) =>
  app.request(
    `https://${ADMIN_HOST}/admin/api/principals/${sub}/delete`,
    { method: "POST", headers: { [ACCESS_JWT_HEADER]: jwt } },
    { DB: env.DB, ADMIN_HOST },
  );

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM passkey_challenges"),
    env.DB.prepare("DELETE FROM passkeys"),
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM email_codes"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM auth_events"),
  ]);
});

describe("POST /admin/api/principals/:id/delete", () => {
  it("JWT がない、または署名が違えば 401・403 で、主体のデータは消えない", async () => {
    await link(env.DB, "p-1", "email_code", "hash-1", { now: () => NOW });

    const noJwt = await app.request(
      `https://${ADMIN_HOST}/admin/api/principals/p-1/delete`,
      { method: "POST" },
      { DB: env.DB, ADMIN_HOST },
    );
    expect(noJwt.status).toBe(401);
    expect((await del("p-1", foreignToken)).status).toBe(403);
    expect(await findPrincipalId(env.DB, "email_code", "hash-1")).toBe("p-1");
  });

  it("削除のあと、その主体のメールアドレスとパスキーとセッションが D1 に残らない", async () => {
    const emailHash = await hashCode("alice@example.org", HASH_KEY);
    await link(env.DB, "p-1", "email_code", emailHash, { now: () => NOW });
    await issueCode("alice@example.org", {
      db: env.DB,
      hashKey: HASH_KEY,
      mail: new MemoryMailSender(),
      now: () => NOW,
    });

    const auth = await createFakeAuthenticator();
    const regOpts = await createRegistrationOptions({
      db: env.DB,
      rp: RP,
      principalId: "p-1",
      userName: "alice",
      now: () => NOW,
    });
    const regRes = await auth.register({
      challenge: regOpts.challenge,
      origin: ORIGIN,
      rpId: RP.id,
    });
    const reg = await verifyRegistration({
      db: env.DB,
      rp: RP,
      principalId: "p-1",
      response: regRes,
      name: "PC",
      now: () => NOW,
    });
    expect(reg.ok).toBe(true);

    const store = new SessionStore(env.DB, { now: () => NOW });
    await store.create({
      sub: "p-1",
      service: "engawa",
      amr: "passkey",
      authTime: NOW,
      ttlSeconds: 3600,
    });

    // ほかの主体のデータは残ることを確かめる
    const otherEmailHash = await hashCode("bob@example.org", HASH_KEY);
    await link(env.DB, "p-2", "email_code", otherEmailHash, { now: () => NOW });

    const res = await del("p-1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted: true,
      identities: 2,
      sessions: 1,
      passkeys: 1,
      emailCodes: 1,
      authEvents: 1,
      principalProfiles: 0,
    });

    // メールアドレスとパスキーが D1 に残らない
    const identities = await env.DB.prepare(
      "SELECT sub, provider_subject FROM identities WHERE sub = 'p-1' OR provider_subject = ?",
    )
      .bind(emailHash)
      .all();
    expect(identities.results).toEqual([]);

    const passkeys = await env.DB.prepare(
      "SELECT id FROM passkeys WHERE sub = 'p-1'",
    ).all();
    expect(passkeys.results).toEqual([]);

    const emailCodes = await env.DB.prepare(
      "SELECT id FROM email_codes WHERE destination_hash = ?",
    )
      .bind(emailHash)
      .all();
    expect(emailCodes.results).toEqual([]);

    const sessions = await env.DB.prepare(
      "SELECT id FROM sessions WHERE sub = 'p-1'",
    ).all();
    expect(sessions.results).toEqual([]);

    // 管理の検索 API でも見つからない
    const searchRes = await app.request(
      `https://${ADMIN_HOST}/admin/api/principals?email=${encodeURIComponent("alice@example.org")}`,
      { headers: { [ACCESS_JWT_HEADER]: token } },
      { DB: env.DB, ADMIN_HOST },
    );
    expect(await searchRes.json()).toEqual({ principals: [] });

    // ほかの主体のデータは残る
    expect(await findPrincipalId(env.DB, "email_code", otherEmailHash)).toBe(
      "p-2",
    );
  });

  it("削除のあと、その主体でログインできない（パスキー認証・既存セッション・メールアドレス照合が通らない）", async () => {
    const emailHash = await hashCode("alice@example.org", HASH_KEY);
    await link(env.DB, "p-1", "email_code", emailHash, { now: () => NOW });

    const auth = await createFakeAuthenticator();
    const regOpts = await createRegistrationOptions({
      db: env.DB,
      rp: RP,
      principalId: "p-1",
      userName: "alice",
      now: () => NOW,
    });
    const regRes = await auth.register({
      challenge: regOpts.challenge,
      origin: ORIGIN,
      rpId: RP.id,
    });
    const reg = await verifyRegistration({
      db: env.DB,
      rp: RP,
      principalId: "p-1",
      response: regRes,
      name: "PC",
      now: () => NOW,
    });
    expect(reg.ok).toBe(true);

    const store = new SessionStore(env.DB, { now: () => NOW });
    const session = await store.create({
      sub: "p-1",
      service: "engawa",
      amr: "passkey",
      authTime: NOW,
      ttlSeconds: 3600,
    });

    // 削除前はログイン・セッション検証が通る
    expect((await store.verify(session.token, "engawa")).valid).toBe(true);
    expect(await findPrincipalId(env.DB, "email_code", emailHash)).toBe("p-1");

    const delRes = await del("p-1");
    expect(delRes.status).toBe(200);
    expect((await delRes.json<{ deleted: boolean }>()).deleted).toBe(true);

    // 削除後は既存セッションが無効
    expect(await store.verify(session.token, "engawa")).toMatchObject({
      valid: false,
      reason: "unknown",
    });

    // 削除後はパスキーでのログインができない
    const authOpts = await createAuthenticationOptions({
      db: env.DB,
      rp: RP,
      principalId: "p-1",
      now: () => NOW + 20,
    });
    expect(authOpts.allowCredentials).toEqual([]);
    const assertion = await auth.authenticate({
      challenge: authOpts.challenge,
      origin: ORIGIN,
      rpId: RP.id,
    });
    const authResult = await verifyAuthentication({
      db: env.DB,
      rp: RP,
      service: "engawa",
      response: assertion,
      now: () => NOW + 20,
    });
    expect(authResult).toEqual({ ok: false, reason: "verification_failed" });

    // 削除後はメールアドレスから元の主体が引けない
    expect(await findPrincipalId(env.DB, "email_code", emailHash)).toBeNull();
  });

  it("対象主体の auth_events は sub を NULL にして匿名化し、運営者の admin_action は運営者の sub つきで残る", async () => {
    await recordEvent(env.DB, {
      type: "login",
      principalId: "p-1",
      service: "engawa",
      method: "email_code",
      result: "success",
      occurredAt: NOW,
    });

    expect((await del("p-1")).status).toBe(200);

    const { results } = await env.DB.prepare(
      "SELECT event_type, sub, service, result, created_at FROM auth_events ORDER BY created_at, event_type",
    ).all<Record<string, unknown>>();
    expect(results).toEqual([
      {
        event_type: "login",
        sub: null,
        service: "engawa",
        result: "success",
        created_at: NOW,
      },
      {
        event_type: "admin_action",
        sub: "operator-1",
        service: "admin",
        result: "success",
        created_at: NOW + 10,
      },
    ]);
  });

  it("運営者自身を対象に削除しても、匿名化のあとに admin_action が運営者の sub つきで残る", async () => {
    await recordEvent(env.DB, {
      type: "login",
      principalId: "operator-1",
      service: "engawa",
      method: "email_code",
      result: "success",
      occurredAt: NOW,
    });

    expect((await del("operator-1")).status).toBe(200);

    const { results } = await env.DB.prepare(
      "SELECT event_type, sub, service, result, created_at FROM auth_events ORDER BY created_at, event_type",
    ).all<Record<string, unknown>>();
    expect(results).toEqual([
      {
        event_type: "login",
        sub: null,
        service: "engawa",
        result: "success",
        created_at: NOW,
      },
      {
        event_type: "admin_action",
        sub: "operator-1",
        service: "admin",
        result: "success",
        created_at: NOW + 10,
      },
    ]);
  });

  it("対象主体のデータが何もないときは deleted: false で、admin_action に failure が記録される", async () => {
    const res = await del("no-such");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted: false,
      identities: 0,
      sessions: 0,
      passkeys: 0,
      emailCodes: 0,
      authEvents: 0,
      principalProfiles: 0,
    });

    const { results } = await env.DB.prepare(
      "SELECT event_type, sub, service, result, created_at FROM auth_events WHERE event_type = 'admin_action'",
    ).all<Record<string, unknown>>();
    expect(results).toEqual([
      {
        event_type: "admin_action",
        sub: "operator-1",
        service: "admin",
        result: "failure",
        created_at: NOW + 10,
      },
    ]);
  });
});
