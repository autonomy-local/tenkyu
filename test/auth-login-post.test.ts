import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryMailSender } from "../src/mail/memory";
import { PENDING_LOGIN_FIELD_NAME } from "../src/pending-logins";
import { auth } from "../src/routes/auth";
import { CSRF_COOKIE_NAME, CSRF_FIELD_NAME } from "../src/ui/csrf";
import { hashCode } from "../src/verifiers/email-code/code";

const TOKEN = "test-csrf-token";
const HASH_KEY = "test-hash-key";
const EMAIL = "someone@example.org";

let mail: MemoryMailSender;

/** テスト用の送信の中身を前で入れ、/auth を載せた app */
const buildApp = () => {
  const app = new Hono<{ Variables: { mail?: MemoryMailSender } }>();
  app.use(async (c, next) => {
    c.set("mail", mail);
    await next();
  });
  app.route("/auth", auth);
  return app;
};

const post = (
  path: string,
  fields: Record<string, string>,
  cookieToken: string | null = TOKEN,
  extraHeaders: Record<string, string> = {},
) =>
  buildApp().request(
    `https://example.com${path}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...(cookieToken
          ? { Cookie: `${CSRF_COOKIE_NAME}=${cookieToken}` }
          : {}),
        ...extraHeaders,
      },
      body: new URLSearchParams(fields).toString(),
    },
    { ...env, EMAIL_HASH_KEY: HASH_KEY },
  );

const postLogin = (
  email: string,
  cookieToken: string | null = TOKEN,
  extraHeaders: Record<string, string> = {},
) =>
  post(
    "/auth/login",
    { [CSRF_FIELD_NAME]: TOKEN, email },
    cookieToken,
    extraHeaders,
  );

beforeEach(async () => {
  mail = new MemoryMailSender();
  await env.DB.prepare("DELETE FROM pending_logins").run();
  await env.DB.prepare("DELETE FROM email_codes").run();
});

describe("POST /auth/login", () => {
  it("利用者が POST /auth/login でコードを求めたとき、システムは応答に Set-Cookie を付けず、本文で途中の状態の ID を返す", async () => {
    const response = await postLogin(EMAIL);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/html/);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.getSetCookie()).toEqual([]);

    const body = await response.text();
    expect(body).toContain('<form method="post" action="/auth/code"');
    const pendingId = body.match(
      new RegExp(`name="${PENDING_LOGIN_FIELD_NAME}" value="([^"]+)"`),
    )?.[1];
    expect(pendingId).toBeTruthy();

    expect(mail.sent).toHaveLength(1);
    expect(mail.last()?.to).toBe(EMAIL);
    const code = mail.last()?.text.match(/\d{6}/)?.[0];
    expect(code).toBeTruthy();
    // 届いたコードは、email_codes に置いたハッシュと一致する
    const row = await env.DB.prepare(
      "SELECT code_hash FROM email_codes",
    ).first<{ code_hash: string }>();
    expect(row?.code_hash).toBe(await hashCode(code ?? "", HASH_KEY));
  });

  it("応答の本文とヘッダーは、メールアドレスとコードを含まない", async () => {
    const response = await postLogin(EMAIL);
    const code = mail.last()?.text.match(/\d{6}/)?.[0] ?? "";
    const location = response.headers.get("Location") ?? "";
    const body = await response.text();
    for (const text of [location, body]) {
      expect(text).not.toContain(EMAIL);
      expect(text).not.toContain(code);
    }
  });

  it("頻度の制限を超えたとき、その旨の画面を 429 で返し、メールを送らない", async () => {
    expect((await postLogin(EMAIL)).status).toBe(200);
    const response = await postLogin(EMAIL);
    expect(response.status).toBe(429);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/html/);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.text();
    expect(body).toContain('role="alert"');
    expect(body).toContain("続けて送ることはできません");
    // 入れ直せるよう、フォームと新しい CSRF のトークンを返す
    const cookieToken = response.headers
      .get("Set-Cookie")
      ?.match(new RegExp(`${CSRF_COOKIE_NAME}=([^;]+)`))?.[1];
    expect(cookieToken).toBeTruthy();
    expect(body).toContain(
      `<input type="hidden" name="${CSRF_FIELD_NAME}" value="${cookieToken}"/>`,
    );
    expect(mail.sent).toHaveLength(1);
  });

  it("CSRF のトークンがないと 403 で、コードを発行しない", async () => {
    const response = await postLogin(EMAIL, null);
    expect(response.status).toBe(403);
    expect(mail.sent).toHaveLength(0);
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM email_codes",
    ).first<{ n: number }>();
    expect(row?.n).toBe(0);
  });

  it.each([
    ["空", ""],
    ["@ がない", "someone.example.org"],
    ["空白を含む", "some one@example.org"],
    ["長すぎる", `${"a".repeat(250)}@example.org`],
  ])(
    "メールアドレスの形が違う（%s）と 400 で、コードを発行しない",
    async (_, email) => {
      const response = await postLogin(email);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("形が正しくありません");
      expect(mail.sent).toHaveLength(0);
    },
  );

  it("同じ IP から上限を超えて POST /auth/login に確認コードの発行を要求した場合は、システムは 429 を返し確認コードを発行しない", async () => {
    const ip = "203.0.113.10";
    for (let i = 0; i < 10; i++) {
      const res = await postLogin(`user${i}@example.org`, TOKEN, {
        "CF-Connecting-IP": ip,
      });
      expect(res.status).toBe(200);
    }
    expect(mail.sent).toHaveLength(10);

    // 上限（10回/60秒）を超えた 11 回目は別宛先でも 429 となり、コードを発行・送信しない
    const blocked = await postLogin("user10@example.org", TOKEN, {
      "CF-Connecting-IP": ip,
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Cache-Control")).toBe("no-store");
    expect(await blocked.text()).toContain("続けて送ることはできません");
    expect(mail.sent).toHaveLength(10);

    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM email_codes",
    ).first<{ n: number }>();
    expect(row?.n).toBe(10);

    // 別の IP からの要求は影響を受けず発行できる
    const otherIp = await postLogin("other@example.org", TOKEN, {
      "CF-Connecting-IP": "203.0.113.11",
    });
    expect(otherIp.status).toBe(200);
    expect(mail.sent).toHaveLength(11);
  });
});

describe("GET /auth/code", () => {
  const fetchCode = () =>
    buildApp().request("https://example.com/auth/code", {}, env);

  it("200 と、コードの入力の POST のフォームを返す", async () => {
    const response = await fetchCode();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/html/);
    const body = await response.text();
    expect(body.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(body).toContain('<form method="post" action="/auth/code"');
    expect(body).toMatch(/<input[^>]*name="code"/);
    expect(body).toContain('autocomplete="one-time-code"');
    expect(body.toLowerCase()).not.toContain("<script");
  });

  it("CSRF のトークンを、クッキーとフォームの隠し項目に同じ値で入れ、キャッシュさせない", async () => {
    const response = await fetchCode();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const cookieToken = response.headers
      .get("Set-Cookie")
      ?.match(new RegExp(`${CSRF_COOKIE_NAME}=([^;]+)`))?.[1];
    expect(cookieToken).toBeTruthy();
    expect(await response.text()).toContain(
      `<input type="hidden" name="${CSRF_FIELD_NAME}" value="${cookieToken}"/>`,
    );
  });
});
