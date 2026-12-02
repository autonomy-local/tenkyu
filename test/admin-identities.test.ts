import { env } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import { adminHostOnly } from "../src/admin/host";
import { adminIdentitiesRoutes } from "../src/admin/identities";
import { findPrincipalId, link } from "../src/identities/index";
import { MemoryMailSender } from "../src/mail/memory";
import { hashCode } from "../src/verifiers/email-code/code";
import { issueCode } from "../src/verifiers/email-code/issue";
import {
  EMAIL_CODE_PROVIDER,
  verifyAndResolvePrincipal,
} from "../src/verifiers/email-code/principal";
import { FakePrincipalLedger } from "./fakes/principals";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const ADMIN_HOST = "admin.tenkyu.example";
const KEY = "test-hash-key";
const EMAIL = "alice@example.org";
const NOW = 1_700_000_000;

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
  app.route("/admin/api", adminIdentitiesRoutes({ now: () => NOW + 10 }));
});

const call = (path: string, init: RequestInit = {}, jwt = token) =>
  app.request(
    `https://${ADMIN_HOST}/admin/api${path}`,
    { ...init, headers: { [ACCESS_JWT_HEADER]: jwt } },
    { DB: env.DB, ADMIN_HOST },
  );
const list = (sub: string, jwt = token) =>
  call(`/principals/${sub}/identities`, {}, jwt);
const disableIdentity = (id: string, jwt = token) =>
  call(`/identities/${id}/disable`, { method: "POST" }, jwt);

type ListBody = {
  identities: {
    id: string;
    provider: string;
    created_at: number;
    disabled_at: number | null;
  }[];
};

let emailHash: string;
let emailIdentityId: string;
let firebaseIdentityId: string;
let otherIdentityId: string;

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM identities").run();
  await env.DB.prepare("DELETE FROM email_codes").run();
  await env.DB.prepare("DELETE FROM auth_events").run();
  emailHash = await hashCode(EMAIL, KEY);

  const r1 = await link(env.DB, "p-1", "firebase", "uid-1", {
    now: () => NOW,
    newId: () => "id-firebase-1",
  });
  const r2 = await link(env.DB, "p-1", EMAIL_CODE_PROVIDER, emailHash, {
    now: () => NOW + 1,
    newId: () => "id-email-1",
  });
  const r3 = await link(env.DB, "p-2", "firebase", "uid-2", {
    now: () => NOW + 2,
    newId: () => "id-firebase-2",
  });
  if (!r1.ok || !r2.ok || !r3.ok) throw new Error("ひもづけに失敗した");
  firebaseIdentityId = r1.id;
  emailIdentityId = r2.id;
  otherIdentityId = r3.id;
});

describe("GET /admin/api/principals/:id/identities", () => {
  it("正しい JWT で、その主体の認証の手段だけが返る", async () => {
    const res = await list("p-1");
    expect(res.status).toBe(200);
    expect(await res.json<ListBody>()).toEqual({
      identities: [
        {
          id: firebaseIdentityId,
          provider: "firebase",
          created_at: NOW,
          disabled_at: null,
        },
        {
          id: emailIdentityId,
          provider: EMAIL_CODE_PROVIDER,
          created_at: NOW + 1,
          disabled_at: null,
        },
      ],
    });
  });

  it("一覧に識別子（メールアドレスのハッシュ、uid）を含めない", async () => {
    const text = await (await list("p-1")).text();
    expect(text).not.toContain(emailHash);
    expect(text).not.toContain("uid-1");
  });

  it("認証の手段がない主体は空の配列", async () => {
    const res = await list("no-such");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ identities: [] });
  });

  it("JWT がない、または署名が違えば 401・403", async () => {
    const res = await app.request(
      `https://${ADMIN_HOST}/admin/api/principals/p-1/identities`,
      {},
      { DB: env.DB, ADMIN_HOST },
    );
    expect(res.status).toBe(401);
    expect((await list("p-1", foreignToken)).status).toBe(403);
  });
});

describe("POST /admin/api/identities/:id/disable", () => {
  it("無効化したあと、findPrincipalId とメールコード検証フローの両方でログインが失敗する", async () => {
    expect(await findPrincipalId(env.DB, EMAIL_CODE_PROVIDER, emailHash)).toBe(
      "p-1",
    );

    const res = await disableIdentity(emailIdentityId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ disabled: true });

    expect(
      await findPrincipalId(env.DB, EMAIL_CODE_PROVIDER, emailHash),
    ).toBeNull();

    // 実際のメールコード発行・検証フローでも拒否され、新しい主体が作られない
    const issued = await issueCode(EMAIL, {
      db: env.DB,
      mail: new MemoryMailSender(),
      hashKey: KEY,
      now: () => NOW + 20,
      newCode: () => "314159",
      service: "engawa",
    });
    expect(issued.ok).toBe(true);

    const ledger = new FakePrincipalLedger(() => NOW + 30);
    const verified = await verifyAndResolvePrincipal(EMAIL, "314159", {
      db: env.DB,
      hashKey: KEY,
      now: () => NOW + 30,
      ledger,
      service: "engawa",
    });
    expect(verified).toEqual({ ok: false, reason: "identity_disabled" });
    expect(ledger.principals).toHaveLength(0);

    // ほかの手段やほかの主体の手段は無効化されない
    expect(await findPrincipalId(env.DB, "firebase", "uid-1")).toBe("p-1");
    expect(await findPrincipalId(env.DB, "firebase", "uid-2")).toBe("p-2");
    expect(otherIdentityId).toBe("id-firebase-2");
  });

  it("無効化した時刻が一覧に出る", async () => {
    await disableIdentity(emailIdentityId);
    const body = await (await list("p-1")).json<ListBody>();
    expect(
      body.identities.find((i) => i.id === emailIdentityId)?.disabled_at,
    ).toBe(NOW + 10);
  });

  it("すでに無効化している、または見つからなければ disabled: false", async () => {
    await disableIdentity(emailIdentityId);
    expect(await (await disableIdentity(emailIdentityId)).json()).toEqual({
      disabled: false,
    });
    expect(await (await disableIdentity("no-such")).json()).toEqual({
      disabled: false,
    });
  });

  it("JWT がない、または署名が違えば 401・403 で、無効化しない", async () => {
    const res = await app.request(
      `https://${ADMIN_HOST}/admin/api/identities/${emailIdentityId}/disable`,
      { method: "POST" },
      { DB: env.DB, ADMIN_HOST },
    );
    expect(res.status).toBe(401);
    expect((await disableIdentity(emailIdentityId, foreignToken)).status).toBe(
      403,
    );
    expect(await findPrincipalId(env.DB, EMAIL_CODE_PROVIDER, emailHash)).toBe(
      "p-1",
    );
  });

  it("無効化の操作のあと、運営者の sub を含む記録が auth_events に入り、メールアドレスは入らない", async () => {
    const res = await disableIdentity(emailIdentityId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ disabled: true });

    const { results } = await env.DB.prepare(
      "SELECT event_type, sub, service, amr, result, created_at FROM auth_events WHERE event_type = 'admin_action'",
    ).all<Record<string, unknown>>();
    expect(results).toEqual([
      {
        event_type: "admin_action",
        sub: "operator-1",
        service: "admin",
        amr: null,
        result: "success",
        created_at: NOW + 10,
      },
    ]);
    expect(JSON.stringify(results)).not.toContain("operator@example.org");
  });

  it("無効化できなかったときも、運営者の sub を含む失敗の記録が auth_events に入る", async () => {
    const res = await disableIdentity("no-such");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ disabled: false });

    const { results } = await env.DB.prepare(
      "SELECT event_type, sub, service, amr, result, created_at FROM auth_events WHERE event_type = 'admin_action'",
    ).all<Record<string, unknown>>();
    expect(results).toEqual([
      {
        event_type: "admin_action",
        sub: "operator-1",
        service: "admin",
        amr: null,
        result: "failure",
        created_at: NOW + 10,
      },
    ]);
  });
});
