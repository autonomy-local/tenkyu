import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { SERVICE_HEADER } from "../src/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { SessionStore } from "../src/sessions/store";
import { CSRF_COOKIE_NAME, CSRF_FIELD_NAME } from "../src/ui/csrf";

const URL_LOGOUT = "https://example.com/auth/logout";
const SERVICE = "engawa";
const CSRF = "csrf-token-for-test";

const createSession = () =>
  new SessionStore(env.DB).create({
    sub: "p-1",
    service: SERVICE,
    amr: "email_code",
    authTime: Math.floor(Date.now() / 1000),
    ttlSeconds: 3600,
  });

const postLogout = (options: {
  sessionToken?: string;
  cookieCsrf?: string;
  formCsrf?: string;
  withService?: boolean;
}) => {
  const cookies: string[] = [];
  if (options.cookieCsrf !== undefined)
    cookies.push(`${CSRF_COOKIE_NAME}=${options.cookieCsrf}`);
  if (options.sessionToken !== undefined)
    cookies.push(`${SESSION_COOKIE_NAME}=${options.sessionToken}`);
  const body = new URLSearchParams();
  if (options.formCsrf !== undefined)
    body.set(CSRF_FIELD_NAME, options.formCsrf);
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Cookie: cookies.join("; "),
  };
  if (options.withService !== false) headers[SERVICE_HEADER] = SERVICE;
  return SELF.fetch(URL_LOGOUT, { method: "POST", headers, body });
};

/** 応答の Set-Cookie のうち、セッションのクッキーのもの */
const sessionSetCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM sessions").run();
});

describe("GET /auth/logout", () => {
  it("確認のフォームを返し、CSRF のトークンをクッキーと隠し項目に同じ値で入れる", async () => {
    const response = await SELF.fetch(URL_LOGOUT);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const cookieToken = (response.headers.get("Set-Cookie") ?? "").match(
      new RegExp(`${CSRF_COOKIE_NAME}=([^;]+)`),
    )?.[1];
    expect(cookieToken).toBeTruthy();
    const body = await response.text();
    expect(body).toContain('<form method="post" action="/auth/logout">');
    expect(body).toContain(
      `<input type="hidden" name="${CSRF_FIELD_NAME}" value="${cookieToken}"/>`,
    );
    expect(body.toLowerCase()).not.toContain("<script");
  });

  it("GET だけではセッションを失効させない", async () => {
    const session = await createSession();
    await SELF.fetch(URL_LOGOUT, {
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
        [SERVICE_HEADER]: SERVICE,
      },
    });
    const result = await new SessionStore(env.DB).verify(
      session.token,
      SERVICE,
    );
    expect(result.valid).toBe(true);
  });
});

describe("POST /auth/logout", () => {
  it("ログアウトのあと、そのセッションの検証が失敗する", async () => {
    const session = await createSession();
    const response = await postLogout({
      sessionToken: session.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(response.status).toBe(200);
    const result = await new SessionStore(env.DB).verify(
      session.token,
      SERVICE,
    );
    expect(result).toMatchObject({ valid: false, reason: "revoked" });
  });

  it("応答に、セッションのクッキーを消す Set-Cookie が含まれる", async () => {
    const session = await createSession();
    const response = await postLogout({
      sessionToken: session.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    const cookie = sessionSetCookie(response);
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE_NAME}=;`));
    expect(cookie).toContain("Max-Age=0");
    expect(cookie).toContain("Path=/");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("セッションのクッキーがなくても、クッキーを消す Set-Cookie を返す", async () => {
    const response = await postLogout({ cookieCsrf: CSRF, formCsrf: CSRF });
    expect(response.status).toBe(200);
    expect(sessionSetCookie(response)).toContain("Max-Age=0");
  });

  it("ほかの端末のセッションは失効させない", async () => {
    const mine = await createSession();
    const other = await createSession();
    await postLogout({
      sessionToken: mine.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    const result = await new SessionStore(env.DB).verify(other.token, SERVICE);
    expect(result.valid).toBe(true);
  });

  it("X-Tenkyu-Service がないと 400 で、セッションもクッキーもそのまま", async () => {
    const session = await createSession();
    const response = await postLogout({
      sessionToken: session.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
      withService: false,
    });
    expect(response.status).toBe(400);
    expect(sessionSetCookie(response)).toBeUndefined();
    const result = await new SessionStore(env.DB).verify(
      session.token,
      SERVICE,
    );
    expect(result.valid).toBe(true);
  });

  it.each([
    ["隠し項目がない", { cookieCsrf: CSRF }],
    ["クッキーがない", { formCsrf: CSRF }],
    ["値が違う", { cookieCsrf: CSRF, formCsrf: "other" }],
  ])(
    "CSRF のトークンが合わない（%s）と 403 で、セッションもクッキーもそのまま",
    async (_, csrf) => {
      const session = await createSession();
      const response = await postLogout({
        sessionToken: session.token,
        ...csrf,
      });
      expect(response.status).toBe(403);
      expect(sessionSetCookie(response)).toBeUndefined();
      const result = await new SessionStore(env.DB).verify(
        session.token,
        SERVICE,
      );
      expect(result.valid).toBe(true);
    },
  );
});
