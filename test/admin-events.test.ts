import { env } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import {
  EVENTS_DEFAULT_LIMIT,
  EVENTS_MAX_LIMIT,
  principalEventsRoutes,
} from "../src/admin/events";
import { adminHostOnly } from "../src/admin/host";
import { recordEvent } from "../src/events/record";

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
    new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "access-1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setSubject("operator-1")
      .setIssuedAt(NOW)
      .setExpirationTime(NOW + 600)
      .sign(key);
  token = await sign(keys.privateKey);
  foreignToken = await sign(other.privateKey);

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
  app.route("/admin/api", principalEventsRoutes());
});

const get = (path: string, jwt = token) =>
  app.request(
    `https://${ADMIN_HOST}/admin/api${path}`,
    { headers: { [ACCESS_JWT_HEADER]: jwt } },
    { DB: env.DB, ADMIN_HOST },
  );

type Body = { events: { id: string; created_at: number }[]; limit: number };
type EventsBody = {
  events: {
    id: string;
    event_type: string;
    sub: string | null;
    service: string;
    amr: string | null;
    result: string;
    created_at: number;
  }[];
  limit: number;
  next_cursor: string | null;
};

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM auth_events").run();
});

const seed = async (sub: string, count: number, prefix: string) => {
  for (let i = 0; i < count; i++) {
    await recordEvent(
      env.DB,
      {
        type: "login",
        principalId: sub,
        service: "engawa",
        method: "email_code",
        result: "success",
        occurredAt: NOW + i,
      },
      { newId: () => `${prefix}-${String(i).padStart(3, "0")}` },
    );
  }
};

describe("GET /admin/api/principals/:id/events", () => {
  it("正しい JWT で、その主体の記録だけが新しい順に返る", async () => {
    await seed("p-1", 3, "a");
    await seed("p-2", 2, "b");
    const res = await get("/principals/p-1/events");
    expect(res.status).toBe(200);
    const body = await res.json<Body>();
    expect(body.events.map((e) => e.id)).toEqual(["a-002", "a-001", "a-000"]);
    expect(body.events[0]).toEqual({
      id: "a-002",
      event_type: "login",
      service: "engawa",
      amr: "email_code",
      result: "success",
      created_at: NOW + 2,
    });
  });

  it("件数の上限が効く", async () => {
    await seed("p-1", EVENTS_MAX_LIMIT + 5, "a");
    const limited = await (
      await get("/principals/p-1/events?limit=2")
    ).json<Body>();
    expect(limited.events.map((e) => e.id)).toEqual(["a-204", "a-203"]);

    const byDefault = await (await get("/principals/p-1/events")).json<Body>();
    expect(byDefault.events).toHaveLength(EVENTS_DEFAULT_LIMIT);

    const tooMany = await (
      await get("/principals/p-1/events?limit=10000")
    ).json<Body>();
    expect(tooMany.events).toHaveLength(EVENTS_MAX_LIMIT);
    expect(tooMany.limit).toBe(EVENTS_MAX_LIMIT);
  });

  it("記録のない主体は空の配列", async () => {
    expect(await (await get("/principals/none/events")).json()).toEqual({
      events: [],
      limit: EVENTS_DEFAULT_LIMIT,
    });
  });

  it("JWT がない・署名が違うときは返さない", async () => {
    await seed("p-1", 1, "a");
    const missing = await app.request(
      `https://${ADMIN_HOST}/admin/api/principals/p-1/events`,
      {},
      { DB: env.DB, ADMIN_HOST },
    );
    expect(missing.status).toBe(401);
    expect((await get("/principals/p-1/events", foreignToken)).status).toBe(
      403,
    );
  });
});

describe("GET /admin/api/events", () => {
  const seedMixed = async () => {
    const rows = [
      {
        id: "e-1",
        type: "login" as const,
        principalId: "p-1",
        method: "email_code" as const,
        result: "success" as const,
        occurredAt: NOW + 10,
      },
      {
        id: "e-2",
        type: "code_verify" as const,
        principalId: undefined,
        method: "email_code" as const,
        result: "failure" as const,
        occurredAt: NOW + 20,
      },
      {
        id: "e-3",
        type: "login" as const,
        principalId: "p-2",
        method: "firebase" as const,
        result: "failure" as const,
        occurredAt: NOW + 30,
      },
      {
        id: "e-4",
        type: "logout" as const,
        principalId: "p-1",
        method: undefined,
        result: "success" as const,
        occurredAt: NOW + 40,
      },
    ];
    for (const r of rows) {
      await recordEvent(
        env.DB,
        {
          type: r.type,
          principalId: r.principalId,
          service: "engawa",
          method: r.method,
          result: r.result,
          occurredAt: r.occurredAt,
        },
        { newId: () => r.id },
      );
    }
  };

  it("主体（sub）で絞り込める", async () => {
    await seedMixed();
    const res = await get("/events?sub=p-1");
    expect(res.status).toBe(200);
    const body = await res.json<EventsBody>();
    expect(body.events.map((e) => e.id)).toEqual(["e-4", "e-1"]);
    expect(body.events[0]?.sub).toBe("p-1");
    expect(body.next_cursor).toBeNull();
  });

  it("期間（from / to）で絞り込める", async () => {
    await seedMixed();
    const range = await (
      await get(`/events?from=${NOW + 20}&to=${NOW + 30}`)
    ).json<EventsBody>();
    expect(range.events.map((e) => e.id)).toEqual(["e-3", "e-2"]);

    const fromOnly = await (
      await get(`/events?from=${NOW + 30}`)
    ).json<EventsBody>();
    expect(fromOnly.events.map((e) => e.id)).toEqual(["e-4", "e-3"]);

    const toOnly = await (
      await get(`/events?to=${NOW + 20}`)
    ).json<EventsBody>();
    expect(toOnly.events.map((e) => e.id)).toEqual(["e-2", "e-1"]);
  });

  it("種類（event_type）で絞り込める", async () => {
    await seedMixed();
    const body = await (
      await get("/events?event_type=login")
    ).json<EventsBody>();
    expect(body.events.map((e) => e.id)).toEqual(["e-3", "e-1"]);
  });

  it("結果（result）で絞り込める", async () => {
    await seedMixed();
    const body = await (await get("/events?result=failure")).json<EventsBody>();
    expect(body.events.map((e) => e.id)).toEqual(["e-3", "e-2"]);
    expect(body.events[1]?.sub).toBeNull();
  });

  it("複数の絞り込みを組み合わせて使える", async () => {
    await seedMixed();
    const body = await (
      await get(
        `/events?sub=p-1&event_type=login&result=success&from=${NOW}&to=${NOW + 50}`,
      )
    ).json<EventsBody>();
    expect(body.events.map((e) => e.id)).toEqual(["e-1"]);
  });

  it("ページの送り（cursor / next_cursor）が同時刻の記録を含めて効く", async () => {
    // 同じ created_at を持つ記録を混ぜて (created_at DESC, id DESC) の順でページ送りできることを確かめる
    const items = [
      { id: "id-1", at: NOW + 1 },
      { id: "id-2", at: NOW + 2 },
      { id: "id-3", at: NOW + 2 },
      { id: "id-4", at: NOW + 2 },
      { id: "id-5", at: NOW + 3 },
    ];
    for (const item of items) {
      await recordEvent(
        env.DB,
        {
          type: "login",
          principalId: "p-1",
          service: "engawa",
          method: "email_code",
          result: "success",
          occurredAt: item.at,
        },
        { newId: () => item.id },
      );
    }

    const page1 = await (await get("/events?limit=2")).json<EventsBody>();
    expect(page1.events.map((e) => e.id)).toEqual(["id-5", "id-4"]);
    expect(page1.limit).toBe(2);
    expect(page1.next_cursor).not.toBeNull();

    const page2 = await (
      await get(`/events?limit=2&cursor=${page1.next_cursor}`)
    ).json<EventsBody>();
    expect(page2.events.map((e) => e.id)).toEqual(["id-3", "id-2"]);
    expect(page2.next_cursor).not.toBeNull();

    const page3 = await (
      await get(`/events?limit=2&cursor=${page2.next_cursor}`)
    ).json<EventsBody>();
    expect(page3.events.map((e) => e.id)).toEqual(["id-1"]);
    expect(page3.next_cursor).toBeNull();
  });

  it("不正な絞り込みやカーソルは 400 を返す", async () => {
    expect((await get("/events?from=abc")).status).toBe(400);
    expect((await get("/events?to=1.5")).status).toBe(400);
    expect((await get("/events?cursor=not-a-valid-cursor")).status).toBe(400);
  });

  it("JWT がない・署名が違うときは返さない", async () => {
    await seedMixed();
    const missing = await app.request(
      `https://${ADMIN_HOST}/admin/api/events`,
      {},
      { DB: env.DB, ADMIN_HOST },
    );
    expect(missing.status).toBe(401);
    expect((await get("/events", foreignToken)).status).toBe(403);
  });
});
