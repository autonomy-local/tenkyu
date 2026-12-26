import { env } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import { adminHostOnly } from "../src/admin/host";
import { adminRecoveryRoutes } from "../src/admin/recovery";
import { findPrincipalId } from "../src/identities";
import { hashRecoveryCode, legacyHashRecoveryCode } from "../src/recovery";
import { auth } from "../src/routes/auth";
import { SessionStore } from "../src/sessions/store";
import { CSRF_COOKIE_NAME, CSRF_FIELD_NAME } from "../src/ui/csrf";
import { hashDestination } from "../src/verifiers/email-code/issue";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const ADMIN_HOST = "admin.tenkyu.example";
const HASH_KEY = "test-hash-key";
const NOW = Math.floor(Date.now() / 1000);
const OPERATOR_SUB = "operator-1";
const PRINCIPAL_SUB = "principal-1";

let token: string;
let adminApp: Hono;
let authApp: Hono;
let currentNow = NOW;

beforeAll(async () => {
  const keys = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "access-1" };
  token = await new SignJWT({ email: "operator@example.org" })
    .setProtectedHeader({ alg: "RS256", kid: "access-1" })
    .setIssuer(TEAM)
    .setAudience(AUD)
    .setSubject(OPERATOR_SUB)
    .setIssuedAt(NOW)
    .setExpirationTime(NOW + 600)
    .sign(keys.privateKey);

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
  adminApp.route(
    "/admin/api",
    adminRecoveryRoutes({
      now: () => currentNow,
      ttlSeconds: 3600,
    }),
  );

  authApp = new Hono();
  authApp.route("/auth", auth);
});

beforeEach(async () => {
  currentNow = NOW;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM recovery_codes"),
    env.DB.prepare("DELETE FROM auth_events"),
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM sessions"),
  ]);
});

const issueCodeViaAdmin = (
  principalId: string,
  body: Record<string, unknown>,
) =>
  adminApp.request(
    `https://${ADMIN_HOST}/admin/api/principals/${encodeURIComponent(principalId)}/recovery-codes`,
    {
      method: "POST",
      headers: {
        [ACCESS_JWT_HEADER]: token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    { DB: env.DB, ADMIN_HOST },
  );

const fetchCsrfFromRecoverPage = async (): Promise<{
  csrfToken: string;
  cookie: string;
}> => {
  const res = await authApp.request(
    "https://engawa.example/auth/recover",
    {},
    { DB: env.DB, EMAIL_HASH_KEY: HASH_KEY },
  );
  expect(res.status).toBe(200);
  const html = await res.text();
  const match = new RegExp(`name="${CSRF_FIELD_NAME}" value="([^"]+)"`).exec(
    html,
  );
  const csrfToken = match?.[1] ?? "";
  expect(csrfToken).not.toBe("");
  const setCookie = res.headers.get("set-cookie") ?? "";
  const cookieMatch = new RegExp(`${CSRF_COOKIE_NAME}=([^;]+)`).exec(setCookie);
  const cookieValue = cookieMatch?.[1] ?? "";
  expect(cookieValue).not.toBe("");
  return {
    csrfToken,
    cookie: `${CSRF_COOKIE_NAME}=${cookieValue}`,
  };
};

const postRecover = async (code: string, email: string) => {
  const { csrfToken, cookie } = await fetchCsrfFromRecoverPage();
  const form = new URLSearchParams({
    [CSRF_FIELD_NAME]: csrfToken,
    code,
    email,
  });
  return authApp.request(
    "https://engawa.example/auth/recover",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookie,
      },
      body: form.toString(),
    },
    { DB: env.DB, EMAIL_HASH_KEY: HASH_KEY },
  );
};

describe("対面での本人確認とアカウント回復 (#270)", () => {
  it("担当者が対面での確認の記録を付けて回復のコードを出したとき、システムはコードのハッシュだけを期限つきで保存し、コードを一度だけ画面に出す", async () => {
    const res = await issueCodeViaAdmin(PRINCIPAL_SUB, {
      document_type: "mynumber_card",
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const json = await res.json<{
      id: string;
      code: string;
      expires_at: number;
      document_type: string;
    }>();
    expect(json.code).toBeTruthy();
    expect(json.expires_at).toBe(NOW + 3600);
    expect(json.document_type).toBe("mynumber_card");

    // DB にはコードの平文ではなくハッシュのみが保存されている
    const row = await env.DB.prepare(
      "SELECT id, sub, code_hash, issued_by, document_type, expires_at, consumed_at, created_at FROM recovery_codes WHERE id = ?",
    )
      .bind(json.id)
      .first<{
        id: string;
        sub: string;
        code_hash: string;
        issued_by: string;
        document_type: string;
        expires_at: number;
        consumed_at: number | null;
        created_at: number;
      }>();

    expect(row).toEqual({
      id: json.id,
      sub: PRINCIPAL_SUB,
      code_hash: await hashRecoveryCode(json.code),
      issued_by: OPERATOR_SUB,
      document_type: "mynumber_card",
      expires_at: NOW + 3600,
      consumed_at: null,
      created_at: NOW,
    });
    expect(row?.code_hash).not.toBe(json.code);
  });

  it("利用者が有効な回復のコードと新しいメールアドレスを入れたとき、システムはそのメールアドレスを元の主体の identity としてひもづける", async () => {
    const issueRes = await issueCodeViaAdmin(PRINCIPAL_SUB, {
      document_type: "drivers_license",
    });
    const { code } = await issueRes.json<{ code: string }>();

    const recoverRes = await postRecover(code, "New.User@Example.org");
    expect(recoverRes.status).toBe(200);
    const html = await recoverRes.text();
    expect(html).toContain("アカウントを回復しました");

    const subject = await hashDestination("New.User@Example.org", HASH_KEY);
    const resolvedSub = await findPrincipalId(env.DB, "email_code", subject);
    expect(resolvedSub).toBe(PRINCIPAL_SUB);
  });

  it("期限切れか使用済みの回復のコードを入れた場合は、システムはひもづけを断る", async () => {
    // 1. 使用済みのコード
    const issueRes1 = await issueCodeViaAdmin(PRINCIPAL_SUB, {
      document_type: "passport",
    });
    const { code: usedCode } = await issueRes1.json<{ code: string }>();
    const firstUse = await postRecover(usedCode, "first@example.org");
    expect(firstUse.status).toBe(200);

    const secondUse = await postRecover(usedCode, "second@example.org");
    expect(secondUse.status).toBe(400);
    const secondSubject = await hashDestination("second@example.org", HASH_KEY);
    expect(
      await findPrincipalId(env.DB, "email_code", secondSubject),
    ).toBeNull();

    // 2. 期限切れのコード
    const issueRes2 = await issueCodeViaAdmin(PRINCIPAL_SUB, {
      document_type: "residence_card",
    });
    const { code: expiredCode } = await issueRes2.json<{ code: string }>();

    // recovery_codes の expires_at を過去にする
    await env.DB.prepare(
      "UPDATE recovery_codes SET expires_at = ? WHERE code_hash = ?",
    )
      .bind(NOW - 1, await hashRecoveryCode(expiredCode))
      .run();

    const expiredRes = await postRecover(expiredCode, "expired@example.org");
    expect(expiredRes.status).toBe(400);
    const expiredSubject = await hashDestination(
      "expired@example.org",
      HASH_KEY,
    );
    expect(
      await findPrincipalId(env.DB, "email_code", expiredSubject),
    ).toBeNull();
  });

  it("SHA-384 に替える前（SHA-256）に出した未使用の回復のコードを入れたとき、システムはそのメールアドレスを元の主体にひもづける（#330）", async () => {
    const issueRes = await issueCodeViaAdmin(PRINCIPAL_SUB, {
      document_type: "drivers_license",
    });
    const { code } = await issueRes.json<{ code: string }>();
    // 替える前に出したコードと同じく、code_hash を SHA-256 にする
    await env.DB.prepare(
      "UPDATE recovery_codes SET code_hash = ? WHERE code_hash = ?",
    )
      .bind(await legacyHashRecoveryCode(code), await hashRecoveryCode(code))
      .run();

    const recoverRes = await postRecover(code, "legacy.user@example.org");
    expect(recoverRes.status).toBe(200);
    const subject = await hashDestination("legacy.user@example.org", HASH_KEY);
    expect(await findPrincipalId(env.DB, "email_code", subject)).toBe(
      PRINCIPAL_SUB,
    );

    // 一度使ったら、二度目は断る
    const secondUse = await postRecover(code, "legacy.again@example.org");
    expect(secondUse.status).toBe(400);
  });

  it("新しく出す回復のコードのハッシュは SHA-384（96文字）にする（#330）", async () => {
    const issueRes = await issueCodeViaAdmin(PRINCIPAL_SUB, {
      document_type: "passport",
    });
    const { id } = await issueRes.json<{ id: string }>();
    const row = await env.DB.prepare(
      "SELECT code_hash FROM recovery_codes WHERE id = ?",
    )
      .bind(id)
      .first<{ code_hash: string }>();
    expect(row?.code_hash).toMatch(/^[0-9a-f]{96}$/);
  });

  it("回復のコードを使ったとき、システムはその主体の既存のセッションをすべて失効させる", async () => {
    const store = new SessionStore(env.DB, { now: () => NOW });
    const s1 = await store.create({
      sub: PRINCIPAL_SUB,
      service: "engawa",
      amr: "email_code",
      authTime: NOW,
      ttlSeconds: 3600,
    });
    const s2 = await store.create({
      sub: PRINCIPAL_SUB,
      service: "bunko",
      amr: "email_code",
      authTime: NOW,
      ttlSeconds: 3600,
    });
    const otherSession = await store.create({
      sub: "other-principal",
      service: "engawa",
      amr: "email_code",
      authTime: NOW,
      ttlSeconds: 3600,
    });

    const issueRes = await issueCodeViaAdmin(PRINCIPAL_SUB, {
      document_type: "mynumber_card",
    });
    const { code } = await issueRes.json<{ code: string }>();

    const recoverRes = await postRecover(code, "recovered@example.org");
    expect(recoverRes.status).toBe(200);

    // 対象主体の全セッションが失効していること
    expect(await store.verify(s1.token, "engawa")).toMatchObject({
      valid: false,
      reason: "revoked",
    });
    expect(await store.verify(s2.token, "bunko")).toMatchObject({
      valid: false,
      reason: "revoked",
    });
    // 他の主体のセッションには影響しないこと
    expect(await store.verify(otherSession.token, "engawa")).toMatchObject({
      valid: true,
      sub: "other-principal",
    });
  });

  it("システムは、確認、コードの発行、使用を、担当者と主体を添えて auth_events に残し、書類の番号と個人番号を残さない", async () => {
    const issueRes = await issueCodeViaAdmin(PRINCIPAL_SUB, {
      document_type: "drivers_license",
    });
    expect(issueRes.status).toBe(201);
    const { code } = await issueRes.json<{ code: string }>();

    const recoverRes = await postRecover(code, "audit@example.org");
    expect(recoverRes.status).toBe(200);

    const { results: events } = await env.DB.prepare(
      "SELECT event_type, sub, actor_sub, document_type, result FROM auth_events WHERE event_type IN ('recovery_verify', 'recovery_code_issue', 'recovery_code_use') ORDER BY rowid",
    ).all<{
      event_type: string;
      sub: string | null;
      actor_sub: string | null;
      document_type: string | null;
      result: string;
    }>();

    expect(events).toEqual([
      {
        event_type: "recovery_verify",
        sub: PRINCIPAL_SUB,
        actor_sub: OPERATOR_SUB,
        document_type: "drivers_license",
        result: "success",
      },
      {
        event_type: "recovery_code_issue",
        sub: PRINCIPAL_SUB,
        actor_sub: OPERATOR_SUB,
        document_type: "drivers_license",
        result: "success",
      },
      {
        event_type: "recovery_code_use",
        sub: PRINCIPAL_SUB,
        actor_sub: OPERATOR_SUB,
        document_type: "drivers_license",
        result: "success",
      },
    ]);

    // recovery_codes と auth_events に書類番号や個人番号を保存する列が存在しないこと
    const { results: recCols } = await env.DB.prepare(
      "SELECT name FROM pragma_table_info('recovery_codes')",
    ).all<{ name: string }>();
    const { results: evtCols } = await env.DB.prepare(
      "SELECT name FROM pragma_table_info('auth_events')",
    ).all<{ name: string }>();

    const allColNames = [
      ...recCols.map((c) => c.name.toLowerCase()),
      ...evtCols.map((c) => c.name.toLowerCase()),
    ];
    expect(
      allColNames.filter(
        (n) =>
          n.includes("number") ||
          n.includes("mynumber") ||
          n.includes("doc_no"),
      ),
    ).toEqual([]);
  });
});
