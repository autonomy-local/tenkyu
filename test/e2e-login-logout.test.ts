import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONTRACT_VERSION } from "../src/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { hashCode } from "../src/verifiers/email-code/code";
import { hashDestination } from "../src/verifiers/email-code/issue";

// 仮のサービス（test/fixtures/service/）を通した、ログイン（6桁のコード）→ サービスの操作 → ログアウトの一連の結合テスト。
// 同時セッションの上限（limit_exceeded）と無操作タイムアウト（idle_timeout）で切られた場合に操作が断られることも確かめる。

const SERVICE = "fixture";
const ORIGIN = "https://service.example";
const EMAIL_HASH_KEY = "test-fixture-hash-key";
const TEST_CODE = "123456";

const hiddenFields = (html: string): Record<string, string> => {
  const fields: Record<string, string> = {};
  for (const match of html.matchAll(
    /<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g,
  )) {
    fields[match[1]] = match[2].replace(/&amp;/g, "&");
  }
  return fields;
};

/** 仮のサービスに対してクッキーを保持しながら要求を送るブラウザの代わり */
class ServiceBrowser {
  readonly cookies = new Map<string, string>();

  async request(
    path: string,
    init: { method?: string; form?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    }
    if (init.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
    const response = await env.SERVICE.fetch(`${ORIGIN}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.form ? new URLSearchParams(init.form).toString() : undefined,
      redirect: "manual",
    });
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

  async open(path: string): Promise<Record<string, string>> {
    const response = await this.request(path);
    expect(response.status).toBe(200);
    return hiddenFields(await response.text());
  }

  async submit(
    path: string,
    action: string,
    input: Record<string, string>,
  ): Promise<Response> {
    const hidden = await this.open(path);
    return this.request(action, {
      method: "POST",
      form: { ...hidden, ...input },
    });
  }

  sessionToken(): string | undefined {
    return this.cookies.get(SESSION_COOKIE_NAME);
  }
}

const setServiceControl = async (body: Record<string, unknown>) => {
  const response = await env.SERVICE.fetch(`${ORIGIN}/__control`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
};

const callCheck = (token: string) =>
  env.SERVICE.fetch(`${ORIGIN}/check`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });

/**
 * 仮のサービス経由で6桁のコードによるログインを完了させる。
 * Tenkyu 側のメール送信は MAILER=memory で完結するため、発行された email_codes 行のハッシュを
 * テスト用の固定コードに差し替えて /auth/code へ提出する。
 */
const loginWithEmailCode = async (
  browser: ServiceBrowser,
  email: string,
  returnTo = "/me",
): Promise<string> => {
  const loginPath = `/auth/login?return_to=${encodeURIComponent(returnTo)}`;
  const loginRes = await browser.submit(loginPath, "/auth/login", { email });
  expect(loginRes.status).toBe(200);
  const codeHidden = hiddenFields(await loginRes.text());

  const destinationHash = await hashDestination(email, EMAIL_HASH_KEY);
  const codeHash = await hashCode(TEST_CODE, EMAIL_HASH_KEY);
  await env.DB.prepare(
    "UPDATE email_codes SET code_hash = ? WHERE destination_hash = ? AND consumed_at IS NULL",
  )
    .bind(codeHash, destinationHash)
    .run();

  const codeRes = await browser.request("/auth/code", {
    method: "POST",
    form: { ...codeHidden, code: TEST_CODE },
  });
  expect(codeRes.status).toBe(303);
  expect(codeRes.headers.get("Location")).toBe(returnTo);

  const token = browser.sessionToken();
  expect(token).toBeTruthy();
  return token as string;
};

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM auth_events").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM pending_logins").run();
  await env.DB.prepare("DELETE FROM email_codes").run();
  await env.DB.prepare("DELETE FROM identities").run();
  await env.DB.prepare("DELETE FROM local_session_policies").run();
  await env.DB.prepare("DELETE FROM local_principals").run();
});

afterEach(async () => {
  await setServiceControl({ mode: "reset" });
});

describe("仮のサービスを通したログインからログアウトまでの結合テスト", () => {
  it("6桁コードでログイン→サービス操作→ログアウト→操作が断られる", async () => {
    // ログアウト後の GET /me が即座に Tenkyu へ聞き直すよう、キャッシュ期限を 0 にする
    await setServiceControl({ cacheTtlMs: 0 });
    const browser = new ServiceBrowser();

    const token = await loginWithEmailCode(browser, "alice@example.org");

    // 1. サービスの操作（GET /me と POST /check）が通る
    const meBeforeLogout = await browser.request("/me");
    expect(meBeforeLogout.status).toBe(200);
    const meBody = (await meBeforeLogout.json()) as {
      valid: boolean;
      sub: string;
      service: string;
      amr: string;
      version: number;
    };
    expect(meBody).toMatchObject({
      valid: true,
      service: SERVICE,
      amr: "email_code",
      version: CONTRACT_VERSION,
    });
    expect(meBody.sub).toBeTruthy();

    const checkBeforeLogout = await callCheck(token);
    expect(checkBeforeLogout.status).toBe(200);
    expect(await checkBeforeLogout.json()).toMatchObject({
      valid: true,
      sub: meBody.sub,
      service: SERVICE,
      amr: "email_code",
      version: CONTRACT_VERSION,
    });

    // 2. ログアウト（GET /auth/logout → POST /auth/logout）
    const logoutRes = await browser.submit("/auth/logout", "/auth/logout", {});
    expect(logoutRes.status).toBe(200);
    expect(browser.sessionToken()).toBeUndefined();

    // 3. ログアウト後は仮のサービスの操作が断られる
    const meAfterLogout = await browser.request("/me");
    expect(meAfterLogout.status).toBe(401);

    // 失効したトークンを直接送っても断られる（reason: revoked）
    const meWithOldToken = await env.SERVICE.fetch(`${ORIGIN}/me`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    expect(meWithOldToken.status).toBe(401);
    expect(await meWithOldToken.json()).toEqual({
      valid: false,
      reason: "revoked",
      version: CONTRACT_VERSION,
    });

    const checkAfterLogout = await callCheck(token);
    expect(checkAfterLogout.status).toBe(200);
    expect(await checkAfterLogout.json()).toEqual({
      valid: false,
      reason: "revoked",
      version: CONTRACT_VERSION,
    });
  });

  it("同時セッションの上限で切られたとき、古いセッションでの操作が limit_exceeded で断られる", async () => {
    await setServiceControl({ cacheTtlMs: 0 });
    const email = "bob@example.org";

    const browser1 = new ServiceBrowser();
    const token1 = await loginWithEmailCode(browser1, email);
    expect((await browser1.request("/me")).status).toBe(200);

    // 同一メールアドレスの再送制限（60秒）を避けるため、1回目の発行時刻を過去に戻す
    await env.DB.prepare(
      "UPDATE email_codes SET created_at = created_at - 120",
    ).run();

    // 既定の上限（1セッション）により、2回目のログインで1つ目のセッションが切られる
    const browser2 = new ServiceBrowser();
    const token2 = await loginWithEmailCode(browser2, email);
    expect(token2).not.toBe(token1);

    // 古いセッション（browser1）は GET /me でも POST /check でも断られる
    const me1AfterLimit = await browser1.request("/me");
    expect(me1AfterLimit.status).toBe(401);
    expect(await me1AfterLimit.json()).toEqual({
      valid: false,
      reason: "limit_exceeded",
      version: CONTRACT_VERSION,
    });

    const check1AfterLimit = await callCheck(token1);
    expect(check1AfterLimit.status).toBe(200);
    expect(await check1AfterLimit.json()).toEqual({
      valid: false,
      reason: "limit_exceeded",
      version: CONTRACT_VERSION,
    });

    // 新しいセッション（browser2）は引き続き操作できる
    const me2 = await browser2.request("/me");
    expect(me2.status).toBe(200);
    expect(await me2.json()).toMatchObject({
      valid: true,
      service: SERVICE,
      version: CONTRACT_VERSION,
    });
  });

  it("無操作タイムアウトで切れたとき、仮のサービスの操作が idle_timeout で断られる", async () => {
    await setServiceControl({ cacheTtlMs: 0 });
    const browser = new ServiceBrowser();

    const token = await loginWithEmailCode(browser, "carol@example.org");
    expect((await browser.request("/me")).status).toBe(200);

    // 既定の無操作タイムアウト（1800秒）を超えた状態を作る
    await env.DB.prepare(
      "UPDATE sessions SET last_active_at = last_active_at - 1801",
    ).run();

    const meAfterIdle = await browser.request("/me");
    expect(meAfterIdle.status).toBe(401);
    expect(await meAfterIdle.json()).toEqual({
      valid: false,
      reason: "idle_timeout",
      version: CONTRACT_VERSION,
    });

    const checkAfterIdle = await callCheck(token);
    expect(checkAfterIdle.status).toBe(200);
    expect(await checkAfterIdle.json()).toEqual({
      valid: false,
      reason: "idle_timeout",
      version: CONTRACT_VERSION,
    });
  });
});
