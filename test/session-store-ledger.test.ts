import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { CONTRACT_VERSION, SERVICE_HEADER } from "../src/contract";
import { app as rootApp } from "../src/index";
import { MemoryMailSender } from "../src/mail/memory";
import { auth } from "../src/routes/auth";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { SessionStore } from "../src/sessions/store";

const ORIGIN = "https://service.example";
const SERVICE = "engawa";
const HASH_KEY = "test-hash-key";
const EMAIL = "ledger-test@example.org";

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

const loginByEmailCode = async (
  authApp: Hono<{
    Bindings: typeof env & { EMAIL_HASH_KEY: string };
    Variables: { mail: MemoryMailSender };
  }>,
  mail: MemoryMailSender,
): Promise<string> => {
  const loginRes = await authApp.request(
    `${ORIGIN}/auth/login`,
    { headers: { [SERVICE_HEADER]: SERVICE } },
    { ...env, EMAIL_HASH_KEY: HASH_KEY },
  );
  const loginHidden = hiddenFields(await loginRes.text());
  const loginCsrf = readCookie(loginRes, "__Host-tenkyu_csrf") ?? "";

  const postLoginRes = await authApp.request(
    `${ORIGIN}/auth/login`,
    {
      method: "POST",
      headers: {
        [SERVICE_HEADER]: SERVICE,
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: `__Host-tenkyu_csrf=${loginCsrf}`,
      },
      body: new URLSearchParams({ ...loginHidden, email: EMAIL }).toString(),
    },
    { ...env, EMAIL_HASH_KEY: HASH_KEY },
  );
  expect(postLoginRes.status).toBe(303);
  const pendingCookie = readCookie(postLoginRes, "__Host-tenkyu_login") ?? "";

  const codeRes = await authApp.request(
    `${ORIGIN}/auth/code`,
    {
      headers: {
        [SERVICE_HEADER]: SERVICE,
        Cookie: `__Host-tenkyu_login=${pendingCookie}`,
      },
    },
    { ...env, EMAIL_HASH_KEY: HASH_KEY },
  );
  const codeHidden = hiddenFields(await codeRes.text());
  const codeCsrf = readCookie(codeRes, "__Host-tenkyu_csrf") ?? "";
  const sentCode = mail.last()?.text.match(/\b(\d{6})\b/)?.[1];
  if (!sentCode) throw new Error("確認コードが送信されていない");

  const postCodeRes = await authApp.request(
    `${ORIGIN}/auth/code`,
    {
      method: "POST",
      headers: {
        [SERVICE_HEADER]: SERVICE,
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: `__Host-tenkyu_csrf=${codeCsrf}; __Host-tenkyu_login=${pendingCookie}`,
      },
      body: new URLSearchParams({ ...codeHidden, code: sentCode }).toString(),
    },
    { ...env, EMAIL_HASH_KEY: HASH_KEY },
  );
  expect(postCodeRes.status).toBe(303);
  const token = readCookie(postCodeRes, SESSION_COOKIE_NAME);
  if (!token) throw new Error("セッションが発行されていない");
  return token;
};

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM email_codes"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM auth_events"),
    env.DB.prepare("DELETE FROM local_principals"),
    env.DB.prepare("DELETE FROM local_session_policies"),
  ]);
});

describe("SessionStore ledger wiring in routes", () => {
  it("POST /auth/code で同時セッション上限を超えてログインすると、古いセッションが limit_exceeded で失効する", async () => {
    const mail = new MemoryMailSender();
    // 既定の上限は 1（D1PrincipalLedger の既定値）
    const authApp = new Hono<{
      Bindings: typeof env & { EMAIL_HASH_KEY: string };
      Variables: { mail: MemoryMailSender };
    }>();
    authApp.use("/auth/*", async (c, next) => {
      c.set("mail", mail);
      await next();
    });
    authApp.route("/auth", auth);

    const token1 = await loginByEmailCode(authApp, mail);
    // 同一メールアドレスの再送クールダウンを避ける
    await env.DB.prepare(
      "UPDATE email_codes SET created_at = created_at - 120",
    ).run();
    const token2 = await loginByEmailCode(authApp, mail);

    const verify1 = await rootApp.request(
      "/sessions/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token1, service: SERVICE }),
      },
      env,
    );
    expect(verify1.status).toBe(200);
    expect(await verify1.json()).toEqual({
      valid: false,
      reason: "limit_exceeded",
      version: CONTRACT_VERSION,
    });

    const verify2 = await rootApp.request(
      "/sessions/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token2, service: SERVICE }),
      },
      env,
    );
    expect(verify2.status).toBe(200);
    expect(await verify2.json()).toMatchObject({
      valid: true,
      service: SERVICE,
      version: CONTRACT_VERSION,
    });
  });

  it("POST /sessions/verify で無操作タイムアウトを過ぎたセッションを検証すると idle_timeout を返す", async () => {
    const now = Math.floor(Date.now() / 1000);
    const sub = "p-idle-1";
    await env.DB.prepare(
      "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
    )
      .bind(sub, now)
      .run();
    await env.DB.prepare(
      "INSERT INTO local_session_policies (principal_id, service, max_concurrent_sessions, idle_timeout_seconds) VALUES (?, ?, 2, 60)",
    )
      .bind(sub, SERVICE)
      .run();

    // 120秒前に作ったセッション（idle_timeout_seconds=60 を超過）
    const { token } = await new SessionStore(env.DB, {
      now: () => now - 120,
    }).create({
      sub,
      service: SERVICE,
      amr: "email_code",
      authTime: now - 120,
      ttlSeconds: 3600,
    });

    const res = await rootApp.request(
      "/sessions/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, service: SERVICE }),
      },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      valid: false,
      reason: "idle_timeout",
      version: CONTRACT_VERSION,
    });
  });
});
