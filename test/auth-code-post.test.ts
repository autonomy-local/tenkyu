import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { SERVICE_HEADER } from "../src/contract";
import { MemoryMailSender } from "../src/mail/memory";
import type { PrincipalLedger } from "../src/principals/types";
import { auth, SESSION_TTL_SECONDS } from "../src/routes/auth";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { SessionStore } from "../src/sessions/store";
import { CSRF_COOKIE_NAME } from "../src/ui/csrf";
import {
  MAX_RETURN_TO_LENGTH,
  openPendingLogin,
  PENDING_LOGIN_COOKIE_NAME,
  sealPendingLogin,
} from "../src/ui/pending-login";
import { MAX_ATTEMPTS } from "../src/verifiers/email-code/verify";
import { FakePrincipalLedger } from "./fakes/principals";

const HASH_KEY = "test-hash-key";
const EMAIL = "someone@example.org";
const SERVICE = "engawa";
const ORIGIN = "https://engawa.example";

let mail: MemoryMailSender;
let ledger: PrincipalLedger;

/** テスト用の送信の中身と台帳を前で入れ、/auth を載せた app */
const buildApp = () => {
  const app = new Hono<{
    Variables: { mail?: MemoryMailSender; ledger?: PrincipalLedger };
  }>();
  app.use(async (c, next) => {
    c.set("mail", mail);
    c.set("ledger", ledger);
    await next();
  });
  app.route("/auth", auth);
  return app;
};

/**
 * JavaScript を使わないブラウザの代わり。クッキーを覚えて次の要求に付け、
 * 画面の HTML から隠し項目を読むだけ。
 */
class Browser {
  readonly cookies = new Map<string, string>();

  async request(
    path: string,
    init: { method?: string; form?: Record<string, string> } = {},
    options: { withService?: boolean; db?: D1Database } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    }
    if (options.withService !== false) headers[SERVICE_HEADER] = SERVICE;
    if (init.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
    const response = await buildApp().request(
      `${ORIGIN}${path}`,
      {
        method: init.method ?? "GET",
        headers,
        body: init.form ? new URLSearchParams(init.form).toString() : undefined,
      },
      { ...env, DB: options.db ?? env.DB, EMAIL_HASH_KEY: HASH_KEY },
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

  /** 画面を取り、フォームの隠し項目を読む */
  async open(path: string): Promise<Record<string, string>> {
    const response = await this.request(path);
    expect(response.status).toBe(200);
    return hiddenFields(await response.text());
  }

  /** 画面を開き、隠し項目に入力を足して送る */
  async submit(
    path: string,
    action: string,
    input: Record<string, string>,
    options: { withService?: boolean; db?: D1Database } = {},
  ): Promise<Response> {
    const hidden = await this.open(path);
    return this.request(
      action,
      { method: "POST", form: { ...hidden, ...input } },
      options,
    );
  }
}

const hiddenFields = (html: string): Record<string, string> => {
  const fields: Record<string, string> = {};
  for (const match of html.matchAll(
    /<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g,
  )) {
    fields[match[1]] = match[2].replace(/&amp;/g, "&");
  }
  return fields;
};

const codeFromMail = () => mail.last()?.text.match(/\d{6}/)?.[0] ?? "";

/** メールアドレスを送り、コードの入力の画面まで進む */
const startLogin = async (browser: Browser, loginPath = "/auth/login") => {
  const response = await browser.submit(loginPath, "/auth/login", {
    email: EMAIL,
  });
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/auth/code");
};

const submitCode = (
  browser: Browser,
  code: string,
  options: { withService?: boolean } = {},
) => browser.submit("/auth/code", "/auth/code", { code }, options);

/** 違うコード（届いたコードの1けた目を変える） */
const wrongCode = (code: string) =>
  `${(Number(code[0]) + 1) % 10}${code.slice(1)}`;

const countRows = async (table: string) =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{
      n: number;
    }>()
  )?.n;

beforeEach(async () => {
  mail = new MemoryMailSender();
  ledger = new FakePrincipalLedger();
  for (const table of ["email_codes", "identities", "sessions", "auth_events"])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

describe("POST /auth/code：メールアドレスの入力からセッションのクッキーまで", () => {
  it("JavaScript を使わない HTTP の要求だけで、メールアドレスの入力→コードの入力→セッションのクッキーが付く、まで進む", async () => {
    const browser = new Browser();
    await startLogin(browser, "/auth/login?return_to=%2Fmypage%3Ftab%3D1");

    const response = await submitCode(browser, codeFromMail());
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/mypage?tab=1");
    expect(response.headers.get("Cache-Control")).toBe("no-store");

    const setCookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    expect(setCookie).not.toContain("Domain=");

    // クッキーのトークンで、このサービスのセッションとして検証が通る
    const token = browser.cookies.get(SESSION_COOKIE_NAME) ?? "";
    const verified = await new SessionStore(env.DB).verify(token, SERVICE);
    expect(verified.valid).toBe(true);
    if (verified.valid) expect(verified.amr).toBe("email_code");

    // 途中の情報のクッキーは消える
    expect(browser.cookies.has(PENDING_LOGIN_COOKIE_NAME)).toBe(false);
  });

  it("初めてのメールアドレスでは主体を作り、2回目は同じ主体でセッションを作る", async () => {
    const first = new Browser();
    await startLogin(first);
    expect((await submitCode(first, codeFromMail())).status).toBe(303);

    // 続けて送る頻度の制限に当たらないよう、1回目のコードを消してから始める
    await env.DB.prepare("DELETE FROM email_codes").run();
    const second = new Browser();
    await startLogin(second);
    expect((await submitCode(second, codeFromMail())).status).toBe(303);

    const subs = await env.DB.prepare("SELECT DISTINCT sub FROM sessions").all<{
      sub: string;
    }>();
    expect(subs.results).toHaveLength(1);
    expect((ledger as FakePrincipalLedger).principals).toHaveLength(1);
  });

  it("ログインの成功を auth_events に残し、メールアドレスとコードは入れない", async () => {
    const browser = new Browser();
    await startLogin(browser);
    const code = codeFromMail();
    await submitCode(browser, code);

    const login = await env.DB.prepare(
      "SELECT * FROM auth_events WHERE event_type = 'login'",
    ).all<Record<string, unknown>>();
    expect(login.results).toHaveLength(1);
    expect(login.results[0]).toMatchObject({
      service: SERVICE,
      amr: "email_code",
      result: "success",
    });
    const all = JSON.stringify(
      (await env.DB.prepare("SELECT * FROM auth_events").all()).results,
    );
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain(code);
  });
});

describe("POST /auth/code：戻り先", () => {
  it.each([
    ["外のドメイン", "https://evil.example/steal"],
    ["スキームなしの外のホスト", "//evil.example/steal"],
    ["バックスラッシュ", "/\\evil.example"],
    ["javascript:", "javascript:alert(1)"],
  ])("%s の戻り先は / に置き換わる", async (_, returnTo) => {
    const browser = new Browser();
    await startLogin(
      browser,
      `/auth/login?return_to=${encodeURIComponent(returnTo)}`,
    );
    const response = await submitCode(browser, codeFromMail());
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/");
  });

  it("隠し項目を書き換えて外のドメインを送っても、/ に置き換わる", async () => {
    const browser = new Browser();
    const response = await browser.submit("/auth/login", "/auth/login", {
      email: EMAIL,
      return_to: "https://evil.example/steal",
    });
    expect(response.status).toBe(303);
    const done = await submitCode(browser, codeFromMail());
    expect(done.headers.get("Location")).toBe("/");
  });

  it("長すぎる戻り先は / に置き換え、途中の情報のクッキーをブラウザの上限に収める", async () => {
    const browser = new Browser();
    const longPath = `/${"a".repeat(4000)}`;
    const response = await browser.submit(
      `/auth/login?return_to=${encodeURIComponent(longPath)}`,
      "/auth/login",
      { email: `${"a".repeat(64)}@${"b".repeat(180)}.example` },
    );
    expect(response.status).toBe(303);
    const setCookie =
      response.headers
        .getSetCookie()
        .find((value) => value.startsWith(`${PENDING_LOGIN_COOKIE_NAME}=`)) ??
      "";
    expect(new TextEncoder().encode(setCookie).byteLength).toBeLessThan(4096);
    const done = await submitCode(browser, codeFromMail());
    expect(done.headers.get("Location")).toBe("/");
  });

  it("上限ちょうどの長さの戻り先は、そのまま戻る", async () => {
    const browser = new Browser();
    const path = `/${"a".repeat(MAX_RETURN_TO_LENGTH - 1)}`;
    await startLogin(browser, `/auth/login?return_to=${path}`);
    const response = await submitCode(browser, codeFromMail());
    expect(response.headers.get("Location")).toBe(path);
  });

  it("戻り先を付けずに始めたときは / に戻る", async () => {
    const browser = new Browser();
    await startLogin(browser);
    const response = await submitCode(browser, codeFromMail());
    expect(response.headers.get("Location")).toBe("/");
  });
});

describe("POST /auth/code：コードが違うとき", () => {
  it("コードが違うと、文言つきで入力の画面を返し、セッションを作らない。正しいコードで続けられる", async () => {
    const browser = new Browser();
    await startLogin(browser);
    const code = codeFromMail();

    const response = await submitCode(browser, wrongCode(code));
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.text();
    expect(body).toContain('role="alert"');
    expect(body).toContain("確認のコードが違います");
    expect(body).toContain('<form method="post" action="/auth/code"');
    expect(body).not.toContain(EMAIL);
    expect(await countRows("sessions")).toBe(0);
    expect(browser.cookies.has(SESSION_COOKIE_NAME)).toBe(false);

    // 途中の情報は残るので、正しいコードを入れ直せる
    expect((await submitCode(browser, code)).status).toBe(303);
    expect(await countRows("sessions")).toBe(1);
  });

  it(`${MAX_ATTEMPTS}回間違えると、正しいコードでも通らず、入れ直しを案内する`, async () => {
    const browser = new Browser();
    await startLogin(browser);
    const code = codeFromMail();
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      expect((await submitCode(browser, wrongCode(code))).status).toBe(400);
    }
    const response = await submitCode(browser, code);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("新しいコードを受け取ってください");
    expect(await countRows("sessions")).toBe(0);
  });

  it("使ったコードをもう一度送ると、入れ直しを案内する", async () => {
    const browser = new Browser();
    await startLogin(browser);
    const code = codeFromMail();
    const pending = browser.cookies.get(PENDING_LOGIN_COOKIE_NAME) ?? "";
    expect((await submitCode(browser, code)).status).toBe(303);

    // 消えた途中の情報のクッキーを戻して、同じコードを送り直す
    browser.cookies.set(PENDING_LOGIN_COOKIE_NAME, pending);
    const response = await submitCode(browser, code);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("このコードは使えなくなりました");
    expect(await countRows("sessions")).toBe(1);
  });

  it.each([
    ["空", ""],
    ["けたが足りない", "12345"],
    ["数字でない", "abcdef"],
  ])("コードの形が違う（%s）と、入力の回数を数えずに断る", async (_, code) => {
    const browser = new Browser();
    await startLogin(browser);
    const response = await submitCode(browser, code);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("6けたの数字");
    const row = await env.DB.prepare(
      "SELECT attempt_count FROM email_codes",
    ).first<{ attempt_count: number }>();
    expect(row?.attempt_count).toBe(0);
  });
});

describe("POST /auth/code：断るとき", () => {
  it("途中の情報のクッキーがないと、メールアドレスの入れ直しを案内する", async () => {
    const browser = new Browser();
    await startLogin(browser);
    browser.cookies.delete(PENDING_LOGIN_COOKIE_NAME);
    const response = await submitCode(browser, codeFromMail());
    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("ログインの途中の情報が見つかりません");
    expect(body).toContain('href="/auth/login"');
    expect(await countRows("sessions")).toBe(0);
  });

  it("途中の情報のクッキーを書き換えると、開けずに断る", async () => {
    const browser = new Browser();
    await startLogin(browser);
    const value = browser.cookies.get(PENDING_LOGIN_COOKIE_NAME) ?? "";
    const flipped = `${value.slice(0, -2)}${value.at(-2) === "A" ? "B" : "A"}${value.at(-1)}`;
    browser.cookies.set(PENDING_LOGIN_COOKIE_NAME, flipped);
    const response = await submitCode(browser, codeFromMail());
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(
      "ログインの途中の情報が見つかりません",
    );
  });

  it("CSRF のトークンがないと 403 で、セッションを作らない", async () => {
    const browser = new Browser();
    await startLogin(browser);
    browser.cookies.delete(CSRF_COOKIE_NAME);
    const response = await browser.request("/auth/code", {
      method: "POST",
      form: { code: codeFromMail() },
    });
    expect(response.status).toBe(403);
    expect(await countRows("sessions")).toBe(0);
  });

  it("要求元のサービスがわからないと 400 で、コードを使わない", async () => {
    const browser = new Browser();
    await startLogin(browser);
    const response = await submitCode(browser, codeFromMail(), {
      withService: false,
    });
    expect(response.status).toBe(400);
    expect(await countRows("sessions")).toBe(0);
    const row = await env.DB.prepare(
      "SELECT attempt_count, consumed_at FROM email_codes",
    ).first<{ attempt_count: number; consumed_at: number | null }>();
    expect(row).toEqual({ attempt_count: 0, consumed_at: null });
  });

  it("台帳で主体を作れないときは 503 で、セッションを作らない", async () => {
    ledger = {
      ...new FakePrincipalLedger(),
      createPrincipal: async () => ({
        ok: false,
        error: { error_code: "internal_error" },
      }),
    } as PrincipalLedger;
    const browser = new Browser();
    await startLogin(browser);
    const response = await submitCode(browser, codeFromMail());
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("新しいコードを受け取ってください");
    expect(await countRows("sessions")).toBe(0);
    // コードは使用済みなので、途中の情報も消して入れ直しに向ける
    expect(browser.cookies.has(PENDING_LOGIN_COOKIE_NAME)).toBe(false);
  });
});

describe("POST /auth/code：セッションを作れないとき", () => {
  /** 条件に当たる文の bind で失敗する D1（ほかはそのまま通す） */
  const failingDb = (
    fails: (sql: string, args: unknown[]) => boolean,
  ): D1Database =>
    new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare") {
          return (sql: string) => {
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get(inner, innerKey) {
                if (innerKey === "bind") {
                  return (...args: unknown[]) => {
                    if (fails(sql, args))
                      throw new Error("D1 の失敗（テスト）");
                    return inner.bind(...args);
                  };
                }
                const value = Reflect.get(inner, innerKey);
                return typeof value === "function" ? value.bind(inner) : value;
              },
            });
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  it.each([
    [
      "セッションの保存",
      (sql: string) => sql.startsWith("INSERT INTO sessions"),
    ],
    [
      "ログインの記録",
      (sql: string, args: unknown[]) =>
        sql.startsWith("INSERT INTO auth_events") && args[1] === "login",
    ],
  ])(
    "%sに失敗すると 503 で、途中の情報を消して入れ直しを案内する",
    async (_, fails) => {
      const browser = new Browser();
      await startLogin(browser);
      const hidden = await browser.open("/auth/code");
      const response = await browser.request(
        "/auth/code",
        { method: "POST", form: { ...hidden, code: codeFromMail() } },
        { db: failingDb(fails) },
      );
      expect(response.status).toBe(503);
      expect(await response.text()).toContain(
        "新しいコードを受け取ってください",
      );
      expect(browser.cookies.has(PENDING_LOGIN_COOKIE_NAME)).toBe(false);
      expect(browser.cookies.has(SESSION_COOKIE_NAME)).toBe(false);
    },
  );
});

describe("途中の情報のクッキー", () => {
  it("メールアドレスを平文で持たず、属性で守る", async () => {
    const browser = new Browser();
    const response = await browser.submit("/auth/login", "/auth/login", {
      email: EMAIL,
    });
    const setCookie =
      response.headers
        .getSetCookie()
        .find((value) => value.startsWith(`${PENDING_LOGIN_COOKIE_NAME}=`)) ??
      "";
    expect(setCookie).not.toContain(EMAIL);
    expect(setCookie).not.toContain(encodeURIComponent(EMAIL));
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Max-Age=600");
    expect(setCookie).not.toContain("Domain=");
  });

  it("期限を過ぎた値と、別の鍵で作った値は開けない", async () => {
    const pending = { email: EMAIL, returnTo: "/" };
    const value = await sealPendingLogin(pending, HASH_KEY, 1_000);
    expect(await openPendingLogin(value, HASH_KEY, 999)).toEqual(pending);
    expect(await openPendingLogin(value, HASH_KEY, 1_000)).toBeNull();
    expect(await openPendingLogin(value, "another-key", 999)).toBeNull();
    expect(await openPendingLogin("not-a-value", HASH_KEY, 999)).toBeNull();
  });
});
