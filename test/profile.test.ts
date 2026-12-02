import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { SERVICE_HEADER } from "../src/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { SessionStore } from "../src/sessions/store";
import { CSRF_COOKIE_NAME, CSRF_FIELD_NAME } from "../src/ui/csrf";
import { PROFILE_NAME_MAX_LENGTH } from "../src/ui/profile";

const URL_PROFILE = "https://example.com/auth/profile";
const URL_VERIFY = "https://example.com/sessions/verify";
const SERVICE = "engawa";
const CSRF = "csrf-token-for-profile-test";

const createSession = (sub = "p-1", service = SERVICE) => {
  const now = Math.floor(Date.now() / 1000);
  return new SessionStore(env.DB, { now: () => now }).create({
    sub,
    service,
    amr: "email_code",
    authTime: now,
    ttlSeconds: 3600,
  });
};

const postForm = (options: {
  name?: string;
  sessionToken?: string;
  cookieCsrf?: string;
  formCsrf?: string;
  service?: string | null;
}) => {
  const cookies: string[] = [];
  if (options.cookieCsrf !== undefined) {
    cookies.push(`${CSRF_COOKIE_NAME}=${options.cookieCsrf}`);
  }
  if (options.sessionToken !== undefined) {
    cookies.push(`${SESSION_COOKIE_NAME}=${options.sessionToken}`);
  }
  const body = new URLSearchParams();
  if (options.formCsrf !== undefined) {
    body.set(CSRF_FIELD_NAME, options.formCsrf);
  }
  if (options.name !== undefined) {
    body.set("name", options.name);
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (cookies.length > 0) headers.Cookie = cookies.join("; ");
  if (options.service !== null) {
    headers[SERVICE_HEADER] = options.service ?? SERVICE;
  }
  return SELF.fetch(URL_PROFILE, { method: "POST", headers, body });
};

const putJson = (options: {
  body: unknown;
  sessionToken?: string;
  service?: string | null;
}) => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.sessionToken !== undefined) {
    headers.Cookie = `${SESSION_COOKIE_NAME}=${options.sessionToken}`;
  }
  if (options.service !== null) {
    headers[SERVICE_HEADER] = options.service ?? SERVICE;
  }
  return SELF.fetch(URL_PROFILE, {
    method: "PUT",
    headers,
    body:
      typeof options.body === "string"
        ? options.body
        : JSON.stringify(options.body),
  });
};

const verifyViaEndpoint = async (token: string, service = SERVICE) => {
  const res = await SELF.fetch(URL_VERIFY, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, service }),
  });
  return res.json<Record<string, unknown>>();
};

beforeEach(async () => {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM principal_profiles"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM local_principals"),
    env.DB.prepare(
      "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
    ).bind("p-1", now),
    env.DB.prepare(
      "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
    ).bind("p-2", now),
  ]);
});

describe("/auth/profile 認証・認可", () => {
  it("未ログイン（セッションクッキーなし）の GET / POST / PUT は 401 で断る", async () => {
    const getRes = await SELF.fetch(URL_PROFILE, {
      headers: { [SERVICE_HEADER]: SERVICE },
    });
    expect(getRes.status).toBe(401);

    const postRes = await postForm({
      name: "山田太郎",
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(postRes.status).toBe(401);

    const putRes = await putJson({ body: { name: "山田太郎" } });
    expect(putRes.status).toBe(401);
  });

  it("無効なセッショントークンや別サービスのセッションは 401 で断る", async () => {
    const otherServiceSession = await createSession("p-1", "bunko");
    const res1 = await SELF.fetch(URL_PROFILE, {
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${otherServiceSession.token}`,
        [SERVICE_HEADER]: SERVICE,
      },
    });
    expect(res1.status).toBe(401);

    const res2 = await SELF.fetch(URL_PROFILE, {
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=invalid-token`,
        [SERVICE_HEADER]: SERVICE,
      },
    });
    expect(res2.status).toBe(401);
  });

  it("X-Tenkyu-Service ヘッダがない場合は 400 で断る", async () => {
    const session = await createSession();
    const res = await SELF.fetch(URL_PROFILE, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    expect(res.status).toBe(400);
  });
});

describe("GET /auth/profile", () => {
  it("HTML フォーム画面を返し、CSRF トークンと Cache-Control: no-store が付く", async () => {
    const session = await createSession();
    const res = await SELF.fetch(URL_PROFILE, {
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
        [SERVICE_HEADER]: SERVICE,
      },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const cookieToken = (res.headers.get("Set-Cookie") ?? "").match(
      new RegExp(`${CSRF_COOKIE_NAME}=([^;]+)`),
    )?.[1];
    expect(cookieToken).toBeTruthy();

    const html = await res.text();
    expect(html).toContain('<form method="post" action="/auth/profile">');
    expect(html).toContain(
      `<input type="hidden" name="${CSRF_FIELD_NAME}" value="${cookieToken}"/>`,
    );
    expect(html.toLowerCase()).not.toContain("<script");
  });

  it("Accept: application/json で現在の表示名を返す（未設定は null）", async () => {
    const session = await createSession();
    const headers = {
      Accept: "application/json",
      Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
      [SERVICE_HEADER]: SERVICE,
    };

    const res1 = await SELF.fetch(URL_PROFILE, { headers });
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({ name: null });

    await putJson({ body: { name: "佐藤花子" }, sessionToken: session.token });
    const res2 = await SELF.fetch(URL_PROFILE, { headers });
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ name: "佐藤花子" });
  });
});

describe("POST /auth/profile（HTML フォーム）とセッション検証の結合", () => {
  it("CSRF トークンがない・一致しない場合は 403 で断り保存しない", async () => {
    const session = await createSession();
    const res = await postForm({
      name: "山田太郎",
      sessionToken: session.token,
      cookieCsrf: CSRF,
      formCsrf: "wrong-csrf",
    });
    expect(res.status).toBe(403);

    const row = await env.DB.prepare(
      "SELECT name FROM principal_profiles WHERE sub = 'p-1'",
    ).first();
    expect(row).toBeNull();
  });

  it("表示名を設定・変更すると保存され、以降のセッション検証の応答に name が含まれる", async () => {
    const session = await createSession("p-1");

    // 設定前：セッション検証に name は含まれない
    const before = await verifyViaEndpoint(session.token);
    expect(before.valid).toBe(true);
    expect("name" in before).toBe(false);

    // 新規設定（前後の空白はトリムされる）
    const createRes = await postForm({
      name: "  山田太郎  ",
      sessionToken: session.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(createRes.status).toBe(200);
    const createHtml = await createRes.text();
    expect(createHtml).toContain("表示名を保存しました。");
    expect(createHtml).toContain('value="山田太郎"');

    const afterCreate = await verifyViaEndpoint(session.token);
    expect(afterCreate).toMatchObject({
      valid: true,
      sub: "p-1",
      name: "山田太郎",
    });
    const storeVerified = await new SessionStore(env.DB).verify(
      session.token,
      SERVICE,
    );
    expect(storeVerified).toMatchObject({
      valid: true,
      sub: "p-1",
      name: "山田太郎",
    });

    // 変更（UPSERT）
    const updateRes = await postForm({
      name: "山田花子",
      sessionToken: session.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(updateRes.status).toBe(200);

    const afterUpdate = await verifyViaEndpoint(session.token);
    expect(afterUpdate).toMatchObject({
      valid: true,
      sub: "p-1",
      name: "山田花子",
    });
  });

  it.each(["", "   ", "\t\n "])(
    "空文字または空白のみの表示名（%j）は 400 で断り、保存しない",
    async (badName) => {
      const session = await createSession("p-1");
      const res = await postForm({
        name: badName,
        sessionToken: session.token,
        cookieCsrf: CSRF,
        formCsrf: CSRF,
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('role="alert"');

      const row = await env.DB.prepare(
        "SELECT name FROM principal_profiles WHERE sub = 'p-1'",
      ).first();
      expect(row).toBeNull();
    },
  );

  it("上限を超える長さの表示名は 400 で断り、上限ちょうどは保存する", async () => {
    const session = await createSession("p-1");
    const tooLong = "あ".repeat(PROFILE_NAME_MAX_LENGTH + 1);
    const badRes = await postForm({
      name: tooLong,
      sessionToken: session.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(badRes.status).toBe(400);
    expect(
      await env.DB.prepare(
        "SELECT name FROM principal_profiles WHERE sub = 'p-1'",
      ).first(),
    ).toBeNull();

    const exact = "あ".repeat(PROFILE_NAME_MAX_LENGTH);
    const okRes = await postForm({
      name: exact,
      sessionToken: session.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(okRes.status).toBe(200);
    const verified = await verifyViaEndpoint(session.token);
    expect(verified).toMatchObject({ valid: true, name: exact });
  });
});

describe("PUT /auth/profile（JSON API）", () => {
  it("表示名を設定・変更でき、セッション検証に反映される", async () => {
    const sessionA = await createSession("p-1");
    const sessionB = await createSession("p-2");

    const res = await putJson({
      body: { name: "鈴木一郎" },
      sessionToken: sessionA.token,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, name: "鈴木一郎" });

    expect(await verifyViaEndpoint(sessionA.token)).toMatchObject({
      valid: true,
      sub: "p-1",
      name: "鈴木一郎",
    });
    const verifiedB = await verifyViaEndpoint(sessionB.token);
    expect("name" in verifiedB).toBe(false);
  });

  it("空文字・空白のみ・上限超過・不正な本文は 400 で断り保存しない", async () => {
    const session = await createSession("p-1");

    for (const bad of [
      { name: "" },
      { name: "   " },
      { name: "a".repeat(PROFILE_NAME_MAX_LENGTH + 1) },
    ]) {
      const res = await putJson({ body: bad, sessionToken: session.token });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_name" });
    }

    for (const badBody of ["not-json", {}, { name: 123 }]) {
      const res = await putJson({ body: badBody, sessionToken: session.token });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }

    expect(
      await env.DB.prepare(
        "SELECT name FROM principal_profiles WHERE sub = 'p-1'",
      ).first(),
    ).toBeNull();
  });
});
