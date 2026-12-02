import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { SERVICE_HEADER } from "../src/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { SessionStore } from "../src/sessions/store";
import { CSRF_COOKIE_NAME, CSRF_FIELD_NAME } from "../src/ui/csrf";
import { listPasskeys } from "../src/verifiers/passkey/manage";
import {
  createRegistrationOptions,
  type RelyingParty,
  verifyRegistration,
} from "../src/verifiers/passkey/register";
import { createFakeAuthenticator } from "./fakes/authenticator";

const rp: RelyingParty = {
  id: "tenkyu.example.jp",
  name: "Tenkyu",
  origins: ["https://tenkyu.example.jp"],
};
const origin = "https://tenkyu.example.jp";
const SERVICE = "engawa";
const PRINCIPAL_A = "principal-a";
const PRINCIPAL_B = "principal-b";
const BASE_URL = "https://example.com/auth/passkeys";
const CSRF = "csrf-token-for-passkeys-ui-test";

let now = 1_700_000_000;

const registerPasskey = async (
  authenticator: Awaited<ReturnType<typeof createFakeAuthenticator>>,
  options: { sub?: string; name?: string } = {},
) => {
  const sub = options.sub ?? PRINCIPAL_A;
  const opts = await createRegistrationOptions({
    db: env.DB,
    rp,
    now: () => now,
    principalId: sub,
    userName: "やまだ",
  });
  const response = await authenticator.register({
    challenge: opts.challenge,
    origin,
    rpId: rp.id,
  });
  const result = await verifyRegistration({
    db: env.DB,
    rp,
    now: () => now,
    principalId: sub,
    response,
    name: options.name ?? "端末",
  });
  if (!result.ok) throw new Error(`登録に失敗: ${result.reason}`);
  return result;
};

const createSession = (sub = PRINCIPAL_A, svc = SERVICE) => {
  const realNow = Math.floor(Date.now() / 1000);
  return new SessionStore(env.DB, { now: () => realNow }).create({
    sub,
    service: svc,
    amr: "email_code",
    authTime: realNow,
    ttlSeconds: 3600,
  });
};

const getHtml = (options: {
  sessionToken?: string;
  service?: string | null;
}) => {
  const headers: Record<string, string> = {
    Accept: "text/html,application/xhtml+xml",
  };
  if (options.sessionToken !== undefined) {
    headers.Cookie = `${SESSION_COOKIE_NAME}=${options.sessionToken}`;
  }
  if (options.service !== null) {
    headers[SERVICE_HEADER] = options.service ?? SERVICE;
  }
  return SELF.fetch(BASE_URL, { headers });
};

const postForm = (
  path: string,
  options: {
    name?: string;
    sessionToken?: string;
    cookieCsrf?: string;
    formCsrf?: string;
    service?: string | null;
  },
) => {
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
  return SELF.fetch(`${BASE_URL}${path}`, { method: "POST", headers, body });
};

beforeEach(async () => {
  now = 1_700_000_000;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM passkey_challenges"),
    env.DB.prepare("DELETE FROM passkeys"),
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM auth_events"),
    env.DB.prepare("DELETE FROM local_principals"),
    env.DB.prepare(
      "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
    ).bind(PRINCIPAL_A, now),
    env.DB.prepare(
      "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
    ).bind(PRINCIPAL_B, now),
  ]);
});

describe("/auth/passkeys 画面の認証・認可", () => {
  it("未ログインまたは別サービスのセッション・サービスヘッダなしを断る", async () => {
    expect((await getHtml({ service: null })).status).toBe(400);
    expect((await getHtml({})).status).toBe(401);

    const otherSvcSession = await createSession(PRINCIPAL_A, "bunko");
    expect(
      (await getHtml({ sessionToken: otherSvcSession.token })).status,
    ).toBe(401);

    expect(
      (
        await postForm("/id-1/rename", {
          name: "新しい名前",
          cookieCsrf: CSRF,
          formCsrf: CSRF,
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await postForm("/id-1/delete", {
          cookieCsrf: CSRF,
          formCsrf: CSRF,
        })
      ).status,
    ).toBe(401);
  });
});

describe("GET /auth/passkeys（HTML 画面）", () => {
  it("自分のパスキー一覧・CSRF トークン・Cache-Control: no-store を返し、スクリプトを含まない", async () => {
    const authA = await createFakeAuthenticator();
    const authB = await createFakeAuthenticator();
    const regA = await registerPasskey(authA, {
      sub: PRINCIPAL_A,
      name: "自分のスマホ",
    });
    await registerPasskey(authB, {
      sub: PRINCIPAL_B,
      name: "他人の端末",
    });

    const sessionA = await createSession(PRINCIPAL_A);
    const res = await getHtml({ sessionToken: sessionA.token });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const cookieToken = (res.headers.get("Set-Cookie") ?? "").match(
      new RegExp(`${CSRF_COOKIE_NAME}=([^;]+)`),
    )?.[1];
    expect(cookieToken).toBeTruthy();

    const html = await res.text();
    expect(html).toContain("パスキーの管理");
    expect(html).toContain("自分のスマホ");
    expect(html).not.toContain("他人の端末");
    expect(html).toContain(
      `<form method="post" action="/auth/passkeys/${regA.passkeyId}/rename">`,
    );
    expect(html).toContain(
      `<form method="post" action="/auth/passkeys/${regA.passkeyId}/delete"`,
    );
    expect(html).toContain(
      `<input type="hidden" name="${CSRF_FIELD_NAME}" value="${cookieToken}"/>`,
    );
    expect(html.toLowerCase()).not.toContain("<script");
  });

  it("パスキーが0件のときは空の案内を出す", async () => {
    const sessionA = await createSession(PRINCIPAL_A);
    const res = await getHtml({ sessionToken: sessionA.token });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("登録されているパスキーはありません。");
  });
});

describe("POST /auth/passkeys/:id/rename（HTML フォーム）", () => {
  it("CSRF トークンがない・一致しない場合は 403 で断り、名前を変えない", async () => {
    const authA = await createFakeAuthenticator();
    const regA = await registerPasskey(authA, {
      sub: PRINCIPAL_A,
      name: "もとの名前",
    });
    const sessionA = await createSession(PRINCIPAL_A);

    const res = await postForm(`/${regA.passkeyId}/rename`, {
      name: "乗っ取り",
      sessionToken: sessionA.token,
      cookieCsrf: CSRF,
      formCsrf: "wrong-csrf",
    });
    expect(res.status).toBe(403);

    const rows = await listPasskeys({ db: env.DB, principalId: PRINCIPAL_A });
    expect(rows[0]?.name).toBe("もとの名前");
  });

  it("画面から名前を変えると一覧に反映される", async () => {
    const authA = await createFakeAuthenticator();
    const regA = await registerPasskey(authA, {
      sub: PRINCIPAL_A,
      name: "古い端末名",
    });
    const sessionA = await createSession(PRINCIPAL_A);

    const renameRes = await postForm(`/${regA.passkeyId}/rename`, {
      name: "  新しい端末名  ",
      sessionToken: sessionA.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(renameRes.status).toBe(200);
    const renameHtml = await renameRes.text();
    expect(renameHtml).toContain("パスキーの名前を変更しました。");
    expect(renameHtml).toContain("新しい端末名");
    expect(renameHtml).not.toContain("古い端末名");

    // 以降の GET /auth/passkeys 一覧にも反映されている
    const listHtmlRes = await getHtml({ sessionToken: sessionA.token });
    expect(listHtmlRes.status).toBe(200);
    const listHtml = await listHtmlRes.text();
    expect(listHtml).toContain("新しい端末名");
    expect(listHtml).not.toContain("古い端末名");
  });

  it("空文字や空白のみは 400 で断り、他人のパスキーは 404 で断る", async () => {
    const authA = await createFakeAuthenticator();
    const authB = await createFakeAuthenticator();
    const regA = await registerPasskey(authA, {
      sub: PRINCIPAL_A,
      name: "A の端末",
    });
    const regB = await registerPasskey(authB, {
      sub: PRINCIPAL_B,
      name: "B の端末",
    });
    const sessionA = await createSession(PRINCIPAL_A);

    const emptyRes = await postForm(`/${regA.passkeyId}/rename`, {
      name: "   ",
      sessionToken: sessionA.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(emptyRes.status).toBe(400);
    expect(await emptyRes.text()).toContain('role="alert"');
    expect(
      (await listPasskeys({ db: env.DB, principalId: PRINCIPAL_A }))[0]?.name,
    ).toBe("A の端末");

    const otherRes = await postForm(`/${regB.passkeyId}/rename`, {
      name: "勝手に変更",
      sessionToken: sessionA.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(otherRes.status).toBe(404);
    expect(await otherRes.text()).toContain('role="alert"');
    expect(
      (await listPasskeys({ db: env.DB, principalId: PRINCIPAL_B }))[0]?.name,
    ).toBe("B の端末");
  });
});

describe("POST /auth/passkeys/:id/delete（HTML フォーム）", () => {
  it("CSRF トークンがない・一致しない場合は 403 で断り、削除しない", async () => {
    const authA = await createFakeAuthenticator();
    const regA = await registerPasskey(authA, {
      sub: PRINCIPAL_A,
      name: "消さない端末",
    });
    const sessionA = await createSession(PRINCIPAL_A);

    const res = await postForm(`/${regA.passkeyId}/delete`, {
      sessionToken: sessionA.token,
      cookieCsrf: CSRF,
      formCsrf: "wrong-csrf",
    });
    expect(res.status).toBe(403);
    expect(
      await listPasskeys({ db: env.DB, principalId: PRINCIPAL_A }),
    ).toHaveLength(1);
  });

  it("画面から削除すると一覧から消え、他人のパスキーは削除できない", async () => {
    const authA = await createFakeAuthenticator();
    const authB = await createFakeAuthenticator();
    const regA = await registerPasskey(authA, {
      sub: PRINCIPAL_A,
      name: "消す端末",
    });
    const regB = await registerPasskey(authB, {
      sub: PRINCIPAL_B,
      name: "B の端末",
    });
    const sessionA = await createSession(PRINCIPAL_A);

    const otherRes = await postForm(`/${regB.passkeyId}/delete`, {
      sessionToken: sessionA.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(otherRes.status).toBe(404);
    expect(
      await listPasskeys({ db: env.DB, principalId: PRINCIPAL_B }),
    ).toHaveLength(1);

    const deleteRes = await postForm(`/${regA.passkeyId}/delete`, {
      sessionToken: sessionA.token,
      cookieCsrf: CSRF,
      formCsrf: CSRF,
    });
    expect(deleteRes.status).toBe(200);
    const deleteHtml = await deleteRes.text();
    expect(deleteHtml).toContain("パスキーを削除しました。");
    expect(deleteHtml).toContain("登録されているパスキーはありません。");
    expect(deleteHtml).not.toContain("消す端末");

    const listHtmlRes = await getHtml({ sessionToken: sessionA.token });
    expect(await listHtmlRes.text()).not.toContain("消す端末");
  });
});
