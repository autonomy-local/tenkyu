import { env } from "cloudflare:test";
import { Hono } from "hono";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
} from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SERVICE_HEADER, type VerifySessionResponse } from "../src/contract";
import { disable, link } from "../src/identities";
import { auth, SESSION_TTL_SECONDS } from "../src/routes/auth";
import { contract } from "../src/routes/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import type { FirebaseVerifyOptions } from "../src/verifiers/firebase/verify";

const PROJECT_ID = "tenkyu-test";
const SERVICE = "engawa";
const ORIGIN = "https://engawa.example";
const PRINCIPAL_ID = "principal-123";
const FIREBASE_UID = "firebase-uid-secret-999";

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let trusted: KeyPair;
let untrusted: KeyPair;
let defaultKeys: FirebaseVerifyOptions["keys"];
let currentKeys: FirebaseVerifyOptions["keys"];

beforeAll(async () => {
  trusted = await generateKeyPair("RS256", { extractable: true });
  untrusted = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(trusted.publicKey)), kid: "key-1" };
  const getKey = createLocalJWKSet({ keys: [jwk] });
  defaultKeys = { getKey: async () => getKey };
});

const buildApp = () => {
  const app = new Hono<{
    Bindings: typeof env & {
      FIREBASE_ENABLED?: string;
      FIREBASE_PROJECT_ID?: string;
    };
    Variables: { firebaseKeys?: FirebaseVerifyOptions["keys"] };
  }>();
  app.use(async (c, next) => {
    c.set("firebaseKeys", currentKeys);
    await next();
  });
  app.route("/auth", auth);
  app.route("/sessions", contract);
  return app;
};

const signIdToken = (
  overrides: JWTPayload = {},
  privateKey: CryptoKey = trusted.privateKey,
) => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: FIREBASE_UID,
    iat: now - 60,
    exp: now + 3600,
    auth_time: now - 120,
    ...overrides,
  })
    .setProtectedHeader({ alg: "RS256", kid: "key-1" })
    .sign(privateKey);
};

const postFirebase = (
  body: unknown,
  options: {
    withService?: boolean;
    firebaseEnabled?: string;
    rawBody?: string;
  } = {},
) => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.withService !== false) headers[SERVICE_HEADER] = SERVICE;
  const testEnv = {
    ...env,
    FIREBASE_ENABLED:
      options.firebaseEnabled === undefined
        ? env.FIREBASE_ENABLED
        : options.firebaseEnabled,
    FIREBASE_PROJECT_ID: PROJECT_ID,
  };
  return buildApp().request(
    `${ORIGIN}/auth/firebase`,
    {
      method: "POST",
      headers,
      body: options.rawBody ?? JSON.stringify(body),
    },
    testEnv,
  );
};

const extractSessionToken = (response: Response): string | null => {
  const setCookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!setCookie) return null;
  const pair = setCookie.split(";")[0];
  return pair.slice(`${SESSION_COOKIE_NAME}=`.length);
};

const countRows = async (table: string) =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{
      n: number;
    }>()
  )?.n;

beforeEach(async () => {
  currentKeys = defaultKeys;
  for (const table of [
    "identities",
    "sessions",
    "auth_events",
    "local_principals",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  await env.DB.prepare(
    "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
  )
    .bind(PRINCIPAL_ID, Math.floor(Date.now() / 1000))
    .run();
});

describe("POST /auth/firebase", () => {
  it("正しいトークンでセッションのクッキーが付き、検証の口の返り値に Firebase の uid が出ない", async () => {
    await link(env.DB, PRINCIPAL_ID, "firebase", FIREBASE_UID);
    const idToken = await signIdToken();

    const response = await postFirebase({ idToken });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true });

    const setCookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    expect(setCookie).not.toContain("Domain=");

    const sessionToken = extractSessionToken(response);
    expect(sessionToken).toBeTruthy();

    // 検証の口（POST /sessions/verify）で確かめ、Firebase の uid が返り値に出ないこと
    const verifyResponse = await buildApp().request(
      `${ORIGIN}/sessions/verify`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: sessionToken, service: SERVICE }),
      },
      env,
    );
    expect(verifyResponse.status).toBe(200);
    const verified = (await verifyResponse.json()) as VerifySessionResponse;
    expect(verified).toMatchObject({
      valid: true,
      sub: PRINCIPAL_ID,
      service: SERVICE,
      amr: "firebase",
    });
    expect(JSON.stringify(verified)).not.toContain(FIREBASE_UID);

    // auth_events にも uid や生のトークンを入れない
    const events = await env.DB.prepare(
      "SELECT * FROM auth_events WHERE event_type = 'login'",
    ).all<Record<string, unknown>>();
    expect(events.results).toHaveLength(1);
    expect(events.results[0]).toMatchObject({
      sub: PRINCIPAL_ID,
      service: SERVICE,
      amr: "firebase",
      result: "success",
    });
    const eventsJson = JSON.stringify(events.results);
    expect(eventsJson).not.toContain(FIREBASE_UID);
    expect(eventsJson).not.toContain(idToken);
  });

  it("設定（FIREBASE_ENABLED=false）で止めたとき、この手段が断られる", async () => {
    await link(env.DB, PRINCIPAL_ID, "firebase", FIREBASE_UID);
    const response = await postFirebase(
      { idToken: await signIdToken() },
      { firebaseEnabled: "false" },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "firebase_disabled" });
    expect(extractSessionToken(response)).toBeNull();
    expect(await countRows("sessions")).toBe(0);
  });

  it("FIREBASE_ENABLED が未設定のときも断られる", async () => {
    await link(env.DB, PRINCIPAL_ID, "firebase", FIREBASE_UID);
    const response = await postFirebase(
      { idToken: await signIdToken() },
      { firebaseEnabled: "" },
    );
    expect(response.status).toBe(403);
    expect(extractSessionToken(response)).toBeNull();
    expect(await countRows("sessions")).toBe(0);
  });

  it("X-Tenkyu-Service がないと 400 でセッションを作らない", async () => {
    await link(env.DB, PRINCIPAL_ID, "firebase", FIREBASE_UID);
    const response = await postFirebase(
      { idToken: await signIdToken() },
      { withService: false },
    );
    expect(response.status).toBe(400);
    expect(await countRows("sessions")).toBe(0);
  });

  it.each([
    ["JSON でない", { rawBody: "not-json" }],
    ["idToken がない", { body: {} }],
    ["idToken が空文字", { body: { idToken: "" } }],
  ])(
    "要求の形が不正（%s）なら 400 でセッションを作らない",
    async (_, input) => {
      const response = await postFirebase(
        "body" in input ? input.body : undefined,
        "rawBody" in input ? { rawBody: input.rawBody } : undefined,
      );
      expect(response.status).toBe(400);
      expect(await countRows("sessions")).toBe(0);
    },
  );

  it("署名が違うトークンは 401 で断り、失敗を記録する", async () => {
    await link(env.DB, PRINCIPAL_ID, "firebase", FIREBASE_UID);
    const response = await postFirebase({
      idToken: await signIdToken({}, untrusted.privateKey),
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "invalid_token" });
    expect(extractSessionToken(response)).toBeNull();
    expect(await countRows("sessions")).toBe(0);

    const events = await env.DB.prepare(
      "SELECT * FROM auth_events WHERE event_type = 'login'",
    ).all<Record<string, unknown>>();
    expect(events.results).toHaveLength(1);
    expect(events.results[0]).toMatchObject({
      sub: null,
      service: SERVICE,
      amr: "firebase",
      result: "failure",
    });
  });

  it("期限切れのトークンは 401 で断る", async () => {
    await link(env.DB, PRINCIPAL_ID, "firebase", FIREBASE_UID);
    const now = Math.floor(Date.now() / 1000);
    const response = await postFirebase({
      idToken: await signIdToken({ exp: now - 10 }),
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "expired" });
    expect(await countRows("sessions")).toBe(0);
  });

  it("公開鍵が取れないときは 503 で断る", async () => {
    currentKeys = {
      getKey: async () => {
        throw new Error("network");
      },
    };
    const response = await postFirebase({ idToken: await signIdToken() });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "keys_unavailable" });
    expect(await countRows("sessions")).toBe(0);
  });

  it("identities にない uid は 403 で断り、セッションも主体も作らない", async () => {
    const response = await postFirebase({ idToken: await signIdToken() });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "identity_disabled" });
    expect(extractSessionToken(response)).toBeNull();
    expect(await countRows("sessions")).toBe(0);
  });

  it("無効化された identities の uid は 403 で断る", async () => {
    const linked = await link(env.DB, PRINCIPAL_ID, "firebase", FIREBASE_UID);
    if (linked.ok) await disable(env.DB, linked.id);
    const response = await postFirebase({ idToken: await signIdToken() });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "identity_disabled" });
    expect(extractSessionToken(response)).toBeNull();
    expect(await countRows("sessions")).toBe(0);
  });
});
