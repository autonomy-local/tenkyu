import { env } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import { adminHostOnly } from "../src/admin/host";
import { adminStatsRoutes } from "../src/admin/stats";
import { disable, link } from "../src/identities/index";
import { hashCode } from "../src/verifiers/email-code/code";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const ADMIN_HOST = "admin.tenkyu.example";
const KEY = "test-hash-key";
const NOW = 1_700_000_000;

let token: string;
let app: Hono;

beforeAll(async () => {
  const keys = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "access-1" };
  token = await new SignJWT({ email: "operator@example.org" })
    .setProtectedHeader({ alg: "RS256", kid: "access-1" })
    .setIssuer(TEAM)
    .setAudience(AUD)
    .setSubject("operator-1")
    .setIssuedAt(NOW)
    .setExpirationTime(NOW + 600)
    .sign(keys.privateKey);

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
  app.route("/admin/api", adminStatsRoutes());
});

const getFirebaseOnlyStats = (headers: Record<string, string> = {}) =>
  app.request(
    `https://${ADMIN_HOST}/admin/api/stats/firebase-only`,
    { headers: { [ACCESS_JWT_HEADER]: token, ...headers } },
    { DB: env.DB, ADMIN_HOST },
  );

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM identities").run();
});

describe("GET /admin/api/stats/firebase-only", () => {
  it("identities が空のときは 0 を返す", async () => {
    const res = await getFirebaseOnlyStats();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 0 });
  });

  it("Firebase だけの主体を数え、メールもある主体は数えない", async () => {
    const opts = { now: () => NOW };
    // p-1: Firebase のみ（数える）
    await link(env.DB, "p-1", "firebase", "uid-1", opts);
    // p-2: Firebase + メール（数えない）
    await link(env.DB, "p-2", "firebase", "uid-2", opts);
    await link(
      env.DB,
      "p-2",
      "email_code",
      await hashCode("p2@example.org", KEY),
      opts,
    );
    // p-3: Firebase + 別の識別子（email_code。数えない）
    await link(env.DB, "p-3", "firebase", "uid-3", opts);
    await link(
      env.DB,
      "p-3",
      "email_code",
      await hashCode("p3@example.org", KEY),
      opts,
    );
    // p-4: メールのみ（数えない）
    await link(
      env.DB,
      "p-4",
      "email_code",
      await hashCode("p4@example.org", KEY),
      opts,
    );
    // p-5: Firebase のみ、かつ複数の firebase 行（1主体として数える）
    await link(env.DB, "p-5", "firebase", "uid-5a", opts);
    await link(env.DB, "p-5", "firebase", "uid-5b", opts);

    const res = await getFirebaseOnlyStats();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 2 });
  });

  it("無効化された手段を考慮して数える", async () => {
    const opts = { now: () => NOW };
    // p-1: Firebase 有効 + メール無効化済み -> 有効な他手段がないため数える
    await link(env.DB, "p-1", "firebase", "uid-1", opts);
    const emailLink = await link(
      env.DB,
      "p-1",
      "email_code",
      await hashCode("p1@example.org", KEY),
      opts,
    );
    if (!emailLink.ok) throw new Error("unexpected link failure");
    await disable(env.DB, emailLink.id, opts);

    // p-2: Firebase 無効化済みのみ -> 有効な Firebase がないため数えない
    const fbLink = await link(env.DB, "p-2", "firebase", "uid-2", opts);
    if (!fbLink.ok) throw new Error("unexpected link failure");
    await disable(env.DB, fbLink.id, opts);

    // p-3: Firebase 無効化済み + メール有効 -> 数えない
    const fbLink3 = await link(env.DB, "p-3", "firebase", "uid-3", opts);
    if (!fbLink3.ok) throw new Error("unexpected link failure");
    await disable(env.DB, fbLink3.id, opts);
    await link(
      env.DB,
      "p-3",
      "email_code",
      await hashCode("p3-active@example.org", KEY),
      opts,
    );

    const res = await getFirebaseOnlyStats();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 1 });
  });

  it("JWT がなければ 401", async () => {
    const res = await app.request(
      `https://${ADMIN_HOST}/admin/api/stats/firebase-only`,
      {},
      { DB: env.DB, ADMIN_HOST },
    );
    expect(res.status).toBe(401);
  });
});
