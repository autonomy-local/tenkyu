import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { CONTRACT_VERSION, SERVICE_HEADER } from "../src/contract";
import { disable, findPrincipalId, link } from "../src/identities/index";
import { MemoryMailSender } from "../src/mail/memory";
import { auth } from "../src/routes/auth";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { PENDING_LOGIN_COOKIE_NAME } from "../src/ui/pending-login";
import { hashDestination } from "../src/verifiers/email-code/issue";
import { EMAIL_CODE_PROVIDER } from "../src/verifiers/email-code/principal";
import { FakePrincipalLedger } from "./fakes/principals";

const SERVICE = "fixture";
const ORIGIN = "https://service.example";
const TEST_EMAIL = "invited@example.org";
const PRINCIPAL_ID = "principal-mizucho-1";

// vitest.config.ts の miniflare.bindings と同じ鍵
const FIXTURE_HASH_KEY = "test-fixture-hash-key";

const registerViaService = (body: Record<string, unknown>) =>
  env.SERVICE.fetch(`${ORIGIN}/register-identity`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const checkSessionViaService = (token: string) =>
  env.SERVICE.fetch(`${ORIGIN}/check`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });

const hiddenFields = (html: string): Record<string, string> => {
  const fields: Record<string, string> = {};
  for (const tag of html.matchAll(/<input\b[^>]*>/gi)) {
    const type = tag[0].match(/\btype=["']?([^"'\s>]+)/i)?.[1];
    const name = tag[0].match(/\bname=["']?([^"'\s>]+)/i)?.[1];
    const value = tag[0].match(/\bvalue=["']([^"']*)/i)?.[1];
    if (type === "hidden" && name && value !== undefined) {
      fields[name] = value;
    }
  }
  return fields;
};

const readCookie = (res: Response, name: string): string | null => {
  for (const raw of res.headers.getSetCookie()) {
    const [pair] = raw.split(";");
    const idx = pair.indexOf("=");
    if (idx !== -1 && pair.slice(0, idx).trim() === name) {
      return pair.slice(idx + 1).trim();
    }
  }
  return null;
};

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM email_codes"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM auth_events"),
    env.DB.prepare("DELETE FROM local_principals"),
  ]);
});

describe("POST /identities/register (Service Binding)", () => {
  it("仮のサービスがメールアドレスと principalId を送ったとき、email_code の identity を作り principalId を返す", async () => {
    const res = await registerViaService({
      email: "  Invited@Example.ORG ",
      principalId: PRINCIPAL_ID,
      service: SERVICE,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      principalId: PRINCIPAL_ID,
      created: true,
      version: CONTRACT_VERSION,
    });

    const hash = await hashDestination(TEST_EMAIL, FIXTURE_HASH_KEY);
    expect(await findPrincipalId(env.DB, EMAIL_CODE_PROVIDER, hash)).toBe(
      PRINCIPAL_ID,
    );
  });

  it("同じメールアドレスと同じ principalId で再び送った場合は、新しく作らず冪等に成功を返す", async () => {
    const first = await registerViaService({
      email: TEST_EMAIL,
      principalId: PRINCIPAL_ID,
      service: SERVICE,
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, created: true });

    const second = await registerViaService({
      email: TEST_EMAIL,
      principalId: PRINCIPAL_ID,
      service: SERVICE,
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({
      ok: true,
      principalId: PRINCIPAL_ID,
      created: false,
      version: CONTRACT_VERSION,
    });

    const countRow = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM identities",
    ).first<{ count: number }>();
    expect(countRow?.count).toBe(1);
  });

  it("同じメールアドレスが別の principalId に結び付いている場合はエラーを返し、identity を変えない", async () => {
    await registerViaService({
      email: TEST_EMAIL,
      principalId: PRINCIPAL_ID,
      service: SERVICE,
    });

    const res = await registerViaService({
      email: TEST_EMAIL,
      principalId: "other-principal-2",
      service: SERVICE,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      reason: "already_linked",
      version: CONTRACT_VERSION,
    });

    const hash = await hashDestination(TEST_EMAIL, FIXTURE_HASH_KEY);
    expect(await findPrincipalId(env.DB, EMAIL_CODE_PROVIDER, hash)).toBe(
      PRINCIPAL_ID,
    );
  });

  it("無効化済みのメールアドレスに対しては identity_disabled を返し、再登録しない", async () => {
    const hash = await hashDestination(TEST_EMAIL, FIXTURE_HASH_KEY);
    const linked = await link(env.DB, PRINCIPAL_ID, EMAIL_CODE_PROVIDER, hash);
    if (!linked.ok) throw new Error("unexpected link failure");
    await disable(env.DB, linked.id);

    const res = await registerViaService({
      email: TEST_EMAIL,
      principalId: PRINCIPAL_ID,
      service: SERVICE,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      reason: "identity_disabled",
      version: CONTRACT_VERSION,
    });
  });

  it("登録を許していないサービスから呼んだ場合は forbidden で拒み、identities に何も書かない", async () => {
    const res = await registerViaService({
      email: TEST_EMAIL,
      principalId: PRINCIPAL_ID,
      service: "untrusted-service",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      ok: false,
      reason: "forbidden",
      version: CONTRACT_VERSION,
    });

    const countRow = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM identities",
    ).first<{ count: number }>();
    expect(countRow?.count).toBe(0);
  });

  it("登録の記録が auth_events に入り、メールアドレスが含まれない", async () => {
    await registerViaService({
      email: TEST_EMAIL,
      principalId: PRINCIPAL_ID,
      service: SERVICE,
    });
    await registerViaService({
      email: TEST_EMAIL,
      principalId: PRINCIPAL_ID,
      service: "untrusted-service",
    });

    const { results } = await env.DB.prepare(
      "SELECT event_type, sub, service, amr, result FROM auth_events ORDER BY rowid",
    ).all<Record<string, unknown>>();
    expect(results).toEqual([
      {
        event_type: "admin_action",
        sub: PRINCIPAL_ID,
        service: SERVICE,
        amr: EMAIL_CODE_PROVIDER,
        result: "success",
      },
      {
        event_type: "admin_action",
        sub: null,
        service: "untrusted-service",
        amr: EMAIL_CODE_PROVIDER,
        result: "failure",
      },
    ]);
    expect(JSON.stringify(results)).not.toContain(TEST_EMAIL);
    expect(JSON.stringify(results)).not.toContain("@");
  });

  it("必須項目が欠けた形式不正の要求でも 400 を返し、auth_events に失敗を記録する", async () => {
    const missingEmailRes = await registerViaService({
      principalId: PRINCIPAL_ID,
      service: SERVICE,
    });
    expect(missingEmailRes.status).toBe(400);
    expect(await missingEmailRes.json()).toEqual({
      ok: false,
      reason: "invalid_request",
      version: CONTRACT_VERSION,
    });

    const malformedJsonRes = await env.SERVICE.fetch(
      `${ORIGIN}/register-identity`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not-json",
      },
    );
    expect(malformedJsonRes.status).toBe(400);

    const { results } = await env.DB.prepare(
      "SELECT event_type, sub, service, amr, result FROM auth_events ORDER BY rowid",
    ).all<Record<string, unknown>>();
    expect(results).toEqual([
      {
        event_type: "admin_action",
        sub: null,
        service: SERVICE,
        amr: EMAIL_CODE_PROVIDER,
        result: "failure",
      },
      {
        event_type: "admin_action",
        sub: null,
        service: "unknown",
        amr: EMAIL_CODE_PROVIDER,
        result: "failure",
      },
    ]);
  });

  it("登録した後にそのメールアドレスで6桁のコードのログインをしたとき、登録した principalId のセッションを作る", async () => {
    const regRes = await registerViaService({
      email: TEST_EMAIL,
      principalId: PRINCIPAL_ID,
      service: SERVICE,
    });
    expect(regRes.status).toBe(200);

    // 呼び出し元の案内どおり、?email= と ?return_to= 付きで /auth/login を開く
    // 事前に Mizucho（および D1 検証用の local_principals）に主体が存在する状態を模擬する
    const mail = new MemoryMailSender();
    const ledger = new FakePrincipalLedger();
    ledger.principals.push({ principal_id: PRINCIPAL_ID, status: "active" });
    await env.DB.prepare(
      "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
    )
      .bind(PRINCIPAL_ID, Math.floor(Date.now() / 1000))
      .run();
    const app = new Hono<{
      Bindings: typeof env & { EMAIL_HASH_KEY: string };
      Variables: { mail: MemoryMailSender; ledger: FakePrincipalLedger };
    }>();
    app.use("/auth/*", async (c, next) => {
      c.set("mail", mail);
      c.set("ledger", ledger);
      await next();
    });
    app.route("/auth", auth);

    const loginPageRes = await app.request(
      `${ORIGIN}/auth/login?email=${encodeURIComponent(TEST_EMAIL)}&return_to=${encodeURIComponent("/welcome")}`,
      { headers: { [SERVICE_HEADER]: SERVICE } },
      { ...env, EMAIL_HASH_KEY: FIXTURE_HASH_KEY },
    );
    expect(loginPageRes.status).toBe(200);
    const loginHtml = await loginPageRes.text();
    expect(loginHtml).toContain(`value="${TEST_EMAIL}"`);
    const loginHidden = hiddenFields(loginHtml);
    const loginCookie = readCookie(loginPageRes, "__Host-tenkyu_csrf") ?? "";

    const postLoginRes = await app.request(
      `${ORIGIN}/auth/login`,
      {
        method: "POST",
        headers: {
          [SERVICE_HEADER]: SERVICE,
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: `__Host-tenkyu_csrf=${loginCookie}`,
        },
        body: new URLSearchParams({
          ...loginHidden,
          email: TEST_EMAIL,
        }).toString(),
      },
      { ...env, EMAIL_HASH_KEY: FIXTURE_HASH_KEY },
    );
    expect(postLoginRes.status).toBe(303);
    expect(postLoginRes.headers.get("Location")).toBe("/auth/code");
    const pendingCookie =
      readCookie(postLoginRes, PENDING_LOGIN_COOKIE_NAME) ?? "";

    const codePageRes = await app.request(
      `${ORIGIN}/auth/code`,
      {
        headers: {
          [SERVICE_HEADER]: SERVICE,
          Cookie: `${PENDING_LOGIN_COOKIE_NAME}=${pendingCookie}`,
        },
      },
      { ...env, EMAIL_HASH_KEY: FIXTURE_HASH_KEY },
    );
    expect(codePageRes.status).toBe(200);
    const codeHtml = await codePageRes.text();
    const codeHidden = hiddenFields(codeHtml);
    const codeCsrf = readCookie(codePageRes, "__Host-tenkyu_csrf") ?? "";
    const sentCode = mail.last()?.text.match(/\b(\d{6})\b/)?.[1];
    if (!sentCode) throw new Error("確認コードが送信されていない");

    const postCodeRes = await app.request(
      `${ORIGIN}/auth/code`,
      {
        method: "POST",
        headers: {
          [SERVICE_HEADER]: SERVICE,
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: `__Host-tenkyu_csrf=${codeCsrf}; ${PENDING_LOGIN_COOKIE_NAME}=${pendingCookie}`,
        },
        body: new URLSearchParams({
          ...codeHidden,
          code: sentCode,
        }).toString(),
      },
      { ...env, EMAIL_HASH_KEY: FIXTURE_HASH_KEY },
    );
    expect(postCodeRes.status).toBe(303);
    expect(postCodeRes.headers.get("Location")).toBe("/welcome");

    const sessionToken = readCookie(postCodeRes, SESSION_COOKIE_NAME);
    if (!sessionToken) throw new Error("セッションクッキーが発行されていない");

    // 発行されたセッションを Service Binding 経由で検証し、事前登録した principalId に一致することを確かめる
    const verifyRes = await checkSessionViaService(sessionToken);
    expect(verifyRes.status).toBe(200);
    expect(await verifyRes.json()).toMatchObject({
      valid: true,
      sub: PRINCIPAL_ID,
      service: SERVICE,
      amr: EMAIL_CODE_PROVIDER,
    });
    // 事前登録済みのため、台帳で新しい主体は作られていない
    expect(ledger.principals).toHaveLength(1);
  });
});
