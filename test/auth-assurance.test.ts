import { env } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import { adminHostOnly } from "../src/admin/host";
import { adminSessionsRoutes } from "../src/admin/sessions";
import {
  CONTRACT_VERSION,
  SERVICE_HEADER,
  type VerifySessionSuccess,
} from "../src/contract";
import { MemoryMailSender } from "../src/mail/memory";
import { PENDING_LOGIN_FIELD_NAME } from "../src/pending-logins";
import { auth } from "../src/routes/auth";
import { contract } from "../src/routes/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { SessionStore } from "../src/sessions/store";
import { CSRF_COOKIE_NAME, CSRF_FIELD_NAME } from "../src/ui/csrf";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const ADMIN_HOST = "admin.tenkyu.example";
const HASH_KEY = "test-hash-key";
const SERVICE = "engawa";
const ORIGIN = "https://engawa.example";
const OPERATOR_SUB = "operator-1";
const NOW = Math.floor(Date.now() / 1000);

let operatorJwt: string;
let foreignJwt: string;
let adminApp: Hono;
let authApp: Hono;
let contractApp: Hono;
let mail: MemoryMailSender;

beforeAll(async () => {
  const keys = await generateKeyPair("RS256", { extractable: true });
  const other = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "access-1" };
  const sign = (key: CryptoKey) =>
    new SignJWT({ email: "operator@example.org" })
      .setProtectedHeader({ alg: "RS256", kid: "access-1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setSubject(OPERATOR_SUB)
      .setIssuedAt(NOW)
      .setExpirationTime(NOW + 600)
      .sign(key);
  operatorJwt = await sign(keys.privateKey);
  foreignJwt = await sign(other.privateKey);

  adminApp = new Hono();
  adminApp.use(
    "/admin/api/*",
    adminHostOnly(),
    accessAuth({
      teamDomain: TEAM,
      aud: AUD,
      getKey: createLocalJWKSet({ keys: [jwk] }),
      now: () => NOW * 1000,
    }),
  );
  adminApp.route("/admin/api", adminSessionsRoutes());

  contractApp = new Hono();
  contractApp.route("/sessions", contract);
});

class Browser {
  readonly cookies = new Map<string, string>();

  async request(
    path: string,
    init: { method?: string; form?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { [SERVICE_HEADER]: SERVICE };
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    }
    if (init.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
    const response = await authApp.request(
      `${ORIGIN}${path}`,
      {
        method: init.method ?? "GET",
        headers,
        body: init.form ? new URLSearchParams(init.form).toString() : undefined,
      },
      { ...env, DB: env.DB, EMAIL_HASH_KEY: HASH_KEY },
    );
    for (const setCookie of response.headers.getSetCookie()) {
      const [pair, ...attributes] = setCookie.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a));
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }
}

const extractCsrf = async (res: Response): Promise<string> => {
  const html = await res.text();
  const match = new RegExp(`name="${CSRF_FIELD_NAME}" value="([^"]+)"`).exec(
    html,
  );
  if (!match) throw new Error("CSRF token not found in HTML");
  return match[1];
};

const loginWithEmailCode = async (email: string): Promise<string> => {
  const browser = new Browser();
  const loginPage = await browser.request("/auth/login");
  expect(loginPage.status).toBe(200);
  const csrfLogin = await extractCsrf(loginPage);

  const postLogin = await browser.request("/auth/login", {
    method: "POST",
    form: { [CSRF_FIELD_NAME]: csrfLogin, email },
  });
  // POST /auth/login はコードの入力の画面を直に返し、途中の状態の ID を隠し項目で渡す（#303）
  expect(postLogin.status).toBe(200);
  const codeHtml = await postLogin.text();
  const csrfCode = await extractCsrf(new Response(codeHtml));
  const pendingMatch = new RegExp(
    `name="${PENDING_LOGIN_FIELD_NAME}" value="([^"]+)"`,
  ).exec(codeHtml);
  if (!pendingMatch) throw new Error("pending login id not found in HTML");

  const sent = mail.sent[mail.sent.length - 1];
  const codeMatch = /(\d{6})/.exec(sent.text);
  if (!codeMatch) throw new Error("6-digit code not found in email body");

  const done = await browser.request("/auth/code", {
    method: "POST",
    form: {
      [CSRF_FIELD_NAME]: csrfCode,
      [PENDING_LOGIN_FIELD_NAME]: pendingMatch[1],
      code: codeMatch[1],
    },
  });
  expect(done.status).toBe(303);
  const sessionToken = browser.cookies.get(SESSION_COOKIE_NAME);
  if (!sessionToken) throw new Error("Session cookie not set");
  expect(browser.cookies.get(CSRF_COOKIE_NAME)).toBeDefined();
  return sessionToken;
};

const verifyViaContract = async (
  token: string,
): Promise<VerifySessionSuccess> => {
  const res = await contractApp.request(
    "https://tenkyu.internal/sessions/verify",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, service: SERVICE }),
    },
    { ...env, DB: env.DB },
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as VerifySessionSuccess;
  expect(body.valid).toBe(true);
  return body;
};

const elevateViaAdmin = (
  sessionId: string,
  body: Record<string, unknown>,
  jwt = operatorJwt,
) =>
  adminApp.request(
    `https://${ADMIN_HOST}/admin/api/sessions/${sessionId}/elevate`,
    {
      method: "POST",
      headers: {
        [ACCESS_JWT_HEADER]: jwt,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    { DB: env.DB, ADMIN_HOST },
  );

beforeEach(async () => {
  mail = new MemoryMailSender();
  authApp = new Hono<{
    Variables: { mail?: MemoryMailSender };
  }>();
  authApp.use(async (c, next) => {
    c.set("mail", mail);
    await next();
  });
  authApp.route("/auth", auth);

  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM auth_events"),
    env.DB.prepare("DELETE FROM email_codes"),
    env.DB.prepare("DELETE FROM pending_logins"),
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM local_session_policies"),
    env.DB.prepare("DELETE FROM local_principals"),
  ]);
});

describe("認証の段階（assurance）(#305)", () => {
  it("利用者がメールの6桁のコードでログインしたとき、システムは検証の口で低い段階を返す", async () => {
    const token = await loginWithEmailCode("user-low@example.org");
    const verified = await verifyViaContract(token);
    expect(verified).toMatchObject({
      valid: true,
      service: SERVICE,
      amr: "email_code",
      assurance: "email",
      version: CONTRACT_VERSION,
    });
  });

  it("対面での確認から始めた端末は高い段階になる", async () => {
    await env.DB.prepare(
      "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
    )
      .bind("p-in-person", NOW)
      .run();
    const created = await new SessionStore(env.DB).create({
      sub: "p-in-person",
      service: SERVICE,
      amr: "email_code",
      assurance: "in_person",
      authTime: NOW,
      ttlSeconds: 3600,
    });

    const verified = await verifyViaContract(created.token);
    expect(verified).toMatchObject({
      valid: true,
      sub: "p-in-person",
      service: SERVICE,
      amr: "email_code",
      assurance: "in_person",
      version: CONTRACT_VERSION,
    });
  });

  it("担当者が対面での確認の記録を付けて端末を上げたとき、システムはその端末の検証で高い段階を返し、auth_events に記録を残す", async () => {
    const token = await loginWithEmailCode("user-elevate@example.org");
    const before = await verifyViaContract(token);
    expect(before.assurance).toBe("email");

    const listRes = await adminApp.request(
      `https://${ADMIN_HOST}/admin/api/principals/${before.sub}/sessions`,
      { headers: { [ACCESS_JWT_HEADER]: operatorJwt } },
      { DB: env.DB, ADMIN_HOST },
    );
    expect(listRes.status).toBe(200);
    const { sessions } = await listRes.json<{
      sessions: { id: string; assurance: string }[];
    }>();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].assurance).toBe("email");

    const elevateRes = await elevateViaAdmin(sessions[0].id, {
      document_type: "mynumber_card",
    });
    expect(elevateRes.status).toBe(200);
    expect(await elevateRes.json()).toEqual({ elevated: true });

    const after = await verifyViaContract(token);
    expect(after.assurance).toBe("in_person");
    expect(after.amr).toBe("email_code");

    const { results: events } = await env.DB.prepare(
      "SELECT event_type, sub, actor_sub, document_type, result FROM auth_events WHERE event_type IN ('recovery_verify', 'admin_action') ORDER BY rowid",
    ).all<{
      event_type: string;
      sub: string | null;
      actor_sub: string | null;
      document_type: string | null;
      result: string;
    }>();
    expect(events).toContainEqual({
      event_type: "recovery_verify",
      sub: before.sub,
      actor_sub: OPERATOR_SUB,
      document_type: "mynumber_card",
      result: "success",
    });
    expect(events).toContainEqual({
      event_type: "admin_action",
      sub: OPERATOR_SUB,
      actor_sub: null,
      document_type: null,
      result: "success",
    });
  });

  it("高い段階の利用者が、メールの6桁のコードで別の端末からログインした場合は、システムはその端末に低い段階を返す", async () => {
    const firstToken = await loginWithEmailCode("multi-device@example.org");
    const firstVerified = await verifyViaContract(firstToken);

    // 同時セッション上限を 2 に増やして、別の端末から追加ログインできるようにする
    await env.DB.prepare(
      "INSERT INTO local_session_policies (principal_id, service, max_concurrent_sessions, idle_timeout_seconds) VALUES (?, ?, 2, 1800)",
    )
      .bind(firstVerified.sub, SERVICE)
      .run();

    const listRes = await adminApp.request(
      `https://${ADMIN_HOST}/admin/api/principals/${firstVerified.sub}/sessions`,
      { headers: { [ACCESS_JWT_HEADER]: operatorJwt } },
      { DB: env.DB, ADMIN_HOST },
    );
    const { sessions } = await listRes.json<{ sessions: { id: string }[] }>();
    const elevateRes = await elevateViaAdmin(sessions[0].id, {
      document_type: "drivers_license",
    });
    expect(await elevateRes.json()).toEqual({ elevated: true });
    expect((await verifyViaContract(firstToken)).assurance).toBe("in_person");

    // 2つ目の端末でメールの6桁コードでログイン（送信間隔制限を避けるため、前のコードの記録を空ける）
    await env.DB.prepare("DELETE FROM email_codes").run();
    const secondToken = await loginWithEmailCode("multi-device@example.org");
    const secondVerified = await verifyViaContract(secondToken);
    expect(secondVerified.sub).toBe(firstVerified.sub);
    expect(secondVerified.assurance).toBe("email");
    // 1つ目の端末の高い段階は維持される
    expect((await verifyViaContract(firstToken)).assurance).toBe("in_person");
  });

  it("失効済み・期限切れ・未知のセッション、および不正な書類種類や権限のない要求を断る", async () => {
    const store = new SessionStore(env.DB);
    const revoked = await store.create({
      sub: "p-edge",
      service: SERVICE,
      amr: "email_code",
      authTime: NOW,
      ttlSeconds: 3600,
    });
    await store.revoke(revoked.id);

    expect(
      await (
        await elevateViaAdmin(revoked.id, { document_type: "passport" })
      ).json(),
    ).toEqual({ elevated: false });
    expect(
      await (
        await elevateViaAdmin("no-such-session", { document_type: "passport" })
      ).json(),
    ).toEqual({ elevated: false });

    const active = await store.create({
      sub: "p-edge",
      service: SERVICE,
      amr: "email_code",
      authTime: NOW,
      ttlSeconds: 3600,
    });
    expect(
      (await elevateViaAdmin(active.id, { document_type: "invalid" })).status,
    ).toBe(400);
    expect(
      (
        await elevateViaAdmin(
          active.id,
          { document_type: "passport" },
          foreignJwt,
        )
      ).status,
    ).toBe(403);
  });
});
