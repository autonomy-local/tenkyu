import { env } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import { adminHostOnly } from "../src/admin/host";
import { adminSessionsRoutes } from "../src/admin/sessions";
import { type CreatedSession, SessionStore } from "../src/sessions/store";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const ADMIN_HOST = "admin.tenkyu.example";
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
  app.route("/admin/api", adminSessionsRoutes({ now: () => NOW + 10 }));
});

const call = (path: string, init: RequestInit = {}, jwt = token) =>
  app.request(
    `https://${ADMIN_HOST}/admin/api${path}`,
    { ...init, headers: { [ACCESS_JWT_HEADER]: jwt } },
    { DB: env.DB, ADMIN_HOST },
  );
const list = (sub: string, jwt = token) =>
  call(`/principals/${sub}/sessions`, {}, jwt);
const revoke = (id: string, jwt = token) =>
  call(`/sessions/${id}/revoke`, { method: "POST" }, jwt);

type ListBody = {
  sessions: { id: string; service: string; revoked_at: number | null }[];
};

let store: SessionStore;
let a: CreatedSession;
let b: CreatedSession;
let other: CreatedSession;

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM auth_events").run();
  let clock = NOW;
  store = new SessionStore(env.DB, { now: () => clock });
  const input = { amr: "email_code" as const, authTime: NOW, ttlSeconds: 3600 };
  a = await store.create({ ...input, sub: "p-1", service: "engawa" });
  clock = NOW + 1;
  b = await store.create({ ...input, sub: "p-1", service: "bunko" });
  other = await store.create({ ...input, sub: "p-2", service: "engawa" });
  clock = NOW + 10;
});

describe("GET /admin/api/principals/:id/sessions", () => {
  it("正しい JWT で、その主体のセッションだけが新しい順に返る", async () => {
    const res = await list("p-1");
    expect(res.status).toBe(200);
    const body = await res.json<ListBody>();
    expect(body.sessions.map((s) => s.id)).toEqual([b.id, a.id]);
    expect(body.sessions[0]).toEqual({
      id: b.id,
      service: "bunko",
      amr: "email_code",
      assurance: "email",
      auth_time: NOW,
      created_at: NOW + 1,
      last_active_at: NOW + 1,
      expires_at: NOW + 1 + 3600,
      revoked_at: null,
    });
  });

  it("一覧にセッションの ID（平文のトークン）を含めない", async () => {
    const text = await (await list("p-1")).text();
    expect(text).not.toContain(a.token);
    expect(text).not.toContain(b.token);
  });

  it("セッションがない主体は空の配列", async () => {
    const res = await list("no-such");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sessions: [] });
  });

  it("JWT がない、または署名が違えば 401・403", async () => {
    const res = await app.request(
      `https://${ADMIN_HOST}/admin/api/principals/p-1/sessions`,
      {},
      { DB: env.DB, ADMIN_HOST },
    );
    expect(res.status).toBe(401);
    expect((await list("p-1", foreignToken)).status).toBe(403);
  });

  it("一覧の照会のあと、運営者の sub を含む記録が auth_events に入る", async () => {
    expect((await list("p-1")).status).toBe(200);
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
  });
});

describe("POST /admin/api/sessions/:id/revoke", () => {
  it("失効のあと、そのセッションの検証が失敗する", async () => {
    expect((await store.verify(a.token, "engawa")).valid).toBe(true);
    const res = await revoke(a.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });
    expect(await store.verify(a.token, "engawa")).toMatchObject({
      valid: false,
      reason: "revoked",
    });
    // ほかのセッションは失効しない
    expect((await store.verify(b.token, "bunko")).valid).toBe(true);
    expect((await store.verify(other.token, "engawa")).valid).toBe(true);
  });

  it("失効した時刻が一覧に出る", async () => {
    await revoke(a.id);
    const body = await (await list("p-1")).json<ListBody>();
    expect(body.sessions.find((s) => s.id === a.id)?.revoked_at).toBe(NOW + 10);
  });

  it("すでに失効している、または見つからなければ revoked: false", async () => {
    await revoke(a.id);
    expect(await (await revoke(a.id)).json()).toEqual({ revoked: false });
    expect(await (await revoke("no-such")).json()).toEqual({ revoked: false });
  });

  it("平文のトークンを渡しても失効しない", async () => {
    expect(await (await revoke(a.token)).json()).toEqual({ revoked: false });
    expect((await store.verify(a.token, "engawa")).valid).toBe(true);
  });

  it("JWT がない、または署名が違えば 401・403 で、失効しない", async () => {
    const res = await app.request(
      `https://${ADMIN_HOST}/admin/api/sessions/${a.id}/revoke`,
      { method: "POST" },
      { DB: env.DB, ADMIN_HOST },
    );
    expect(res.status).toBe(401);
    expect((await revoke(a.id, foreignToken)).status).toBe(403);
    expect((await store.verify(a.token, "engawa")).valid).toBe(true);
  });

  it("失効の操作のあと、運営者の sub を含む記録が auth_events に入り、メールアドレスは入らない", async () => {
    const res = await revoke(a.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });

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

  it("失効できなかったときも、運営者の sub を含む失敗の記録が auth_events に入る", async () => {
    const res = await revoke("no-such");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: false });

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
