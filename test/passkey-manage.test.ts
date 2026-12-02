import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { SERVICE_HEADER } from "../src/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { SessionStore } from "../src/sessions/store";
import {
  createAuthenticationOptions,
  verifyAuthentication,
} from "../src/verifiers/passkey/authenticate";
import {
  deletePasskey,
  listPasskeys,
  renamePasskey,
} from "../src/verifiers/passkey/manage";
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
const service = "engawa";
const principalA = "principal-a";
const principalB = "principal-b";
const BASE_URL = "https://example.com/auth/passkeys";

let now = 1_700_000_000;
const base = () => ({ db: env.DB, rp, now: () => now });

const registerPasskey = async (
  authenticator: Awaited<ReturnType<typeof createFakeAuthenticator>>,
  options: { sub?: string; name?: string; service?: string } = {},
) => {
  const sub = options.sub ?? principalA;
  const opts = await createRegistrationOptions({
    ...base(),
    principalId: sub,
    userName: "やまだ",
  });
  const response = await authenticator.register({
    challenge: opts.challenge,
    origin,
    rpId: rp.id,
  });
  const result = await verifyRegistration({
    ...base(),
    principalId: sub,
    response,
    name: options.name ?? "端末",
    ...(options.service !== undefined ? { service: options.service } : {}),
  });
  if (!result.ok) throw new Error(`登録に失敗: ${result.reason}`);
  return result;
};

const loginWithPasskey = async (
  authenticator: Awaited<ReturnType<typeof createFakeAuthenticator>>,
  sub = principalA,
) => {
  const opts = await createAuthenticationOptions(base());
  const response = await authenticator.authenticate({
    challenge: opts.challenge,
    origin,
    rpId: rp.id,
    userHandle: sub,
  });
  return verifyAuthentication({
    ...base(),
    service,
    response,
  });
};

const createSession = (sub = principalA, svc = service) => {
  const realNow = Math.floor(Date.now() / 1000);
  return new SessionStore(env.DB, { now: () => realNow }).create({
    sub,
    service: svc,
    amr: "email_code",
    authTime: realNow,
    ttlSeconds: 3600,
  });
};

const authHeaders = (token: string, svc: string | null = service) => {
  const headers: Record<string, string> = {
    Cookie: `${SESSION_COOKIE_NAME}=${token}`,
    "Content-Type": "application/json",
  };
  if (svc !== null) headers[SERVICE_HEADER] = svc;
  return headers;
};

beforeEach(async () => {
  now = 1_700_000_000;
  await env.DB.prepare("DELETE FROM passkey_challenges").run();
  await env.DB.prepare("DELETE FROM passkeys").run();
  await env.DB.prepare("DELETE FROM identities").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM auth_events").run();
  await env.DB.prepare("DELETE FROM local_principals").run();
  for (const sub of [principalA, principalB]) {
    await env.DB.prepare(
      "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
    )
      .bind(sub, now)
      .run();
  }
});

describe("passkey management (list / rename / delete)", () => {
  it("2つ登録して1つ消すと、消した方でのログインが失敗し、残した方ではログインできる", async () => {
    const auth1 = await createFakeAuthenticator();
    const auth2 = await createFakeAuthenticator();
    const reg1 = await registerPasskey(auth1, { name: "仕事の PC" });
    now += 10;
    await registerPasskey(auth2, { name: "個人のスマホ" });

    now += 10;
    const deleted = await deletePasskey({
      db: env.DB,
      principalId: principalA,
      passkeyId: reg1.passkeyId,
      service,
      now: () => now,
    });
    expect(deleted).toEqual({ ok: true });

    const failedLogin = await loginWithPasskey(auth1);
    expect(failedLogin).toEqual({ ok: false, reason: "verification_failed" });

    const okLogin = await loginWithPasskey(auth2);
    expect(okLogin.ok).toBe(true);
    if (okLogin.ok) {
      expect(okLogin.principalId).toBe(principalA);
    }
  });

  it("ほかの主体のパスキーを消せない（DB の行も残る）", async () => {
    const authB = await createFakeAuthenticator();
    const regB = await registerPasskey(authB, {
      sub: principalB,
      name: "B の端末",
    });

    const result = await deletePasskey({
      db: env.DB,
      principalId: principalA,
      passkeyId: regB.passkeyId,
      service,
      now: () => now,
    });
    expect(result).toEqual({ ok: false, reason: "not_found" });

    const remaining = await listPasskeys({
      db: env.DB,
      principalId: principalB,
    });
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.id).toBe(regB.passkeyId);
  });

  it("削除の記録が auth_events に session_revoke として入る", async () => {
    const auth1 = await createFakeAuthenticator();
    const reg1 = await registerPasskey(auth1, { name: "消す端末" });

    now += 50;
    await deletePasskey({
      db: env.DB,
      principalId: principalA,
      passkeyId: reg1.passkeyId,
      service,
      now: () => now,
    });

    const events = await env.DB.prepare(
      "SELECT event_type, sub, service, amr, result, created_at FROM auth_events ORDER BY created_at",
    ).all();
    expect(events.results).toEqual([
      {
        event_type: "session_revoke",
        sub: principalA,
        service,
        amr: "passkey",
        result: "success",
        created_at: now,
      },
    ]);
  });

  it("削除時の auth_events 記録に失敗したときはパスキーと identities の削除もロールバックされる", async () => {
    const auth1 = await createFakeAuthenticator();
    const reg1 = await registerPasskey(auth1, { name: "ロールバック確認" });

    await env.DB.prepare(
      "CREATE TRIGGER fail_auth_events_insert BEFORE INSERT ON auth_events BEGIN SELECT RAISE(ABORT, 'simulated failure'); END",
    ).run();
    try {
      await expect(
        deletePasskey({
          db: env.DB,
          principalId: principalA,
          passkeyId: reg1.passkeyId,
          service,
          now: () => now,
        }),
      ).rejects.toThrow();
    } finally {
      await env.DB.prepare(
        "DROP TRIGGER IF EXISTS fail_auth_events_insert",
      ).run();
    }

    const remaining = await listPasskeys({
      db: env.DB,
      principalId: principalA,
    });
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.id).toBe(reg1.passkeyId);

    const okLogin = await loginWithPasskey(auth1);
    expect(okLogin.ok).toBe(true);
  });

  it("登録に service を渡すと、成功・失敗が auth_events に記録される", async () => {
    const auth1 = await createFakeAuthenticator();
    await registerPasskey(auth1, { name: "PC", service });

    const opts = await createRegistrationOptions({
      ...base(),
      principalId: principalA,
      userName: "やまだ",
    });
    const badResponse = await auth1.register({
      challenge: opts.challenge,
      origin: "https://evil.example.com",
      rpId: rp.id,
    });
    now += 5;
    const failed = await verifyRegistration({
      ...base(),
      principalId: principalA,
      response: badResponse,
      name: "不正",
      service,
    });
    expect(failed).toEqual({ ok: false, reason: "verification_failed" });

    const events = await env.DB.prepare(
      "SELECT event_type, sub, service, amr, result, created_at FROM auth_events ORDER BY created_at",
    ).all();
    expect(events.results).toEqual([
      {
        event_type: "code_verify",
        sub: principalA,
        service,
        amr: "passkey",
        result: "success",
        created_at: 1_700_000_000,
      },
      {
        event_type: "code_verify",
        sub: principalA,
        service,
        amr: "passkey",
        result: "failure",
        created_at: 1_700_000_005,
      },
    ]);
  });

  it("ほかの主体のパスキーの名前を変えられない・空文字は断る", async () => {
    const authB = await createFakeAuthenticator();
    const regB = await registerPasskey(authB, {
      sub: principalB,
      name: "もとの名前",
    });

    expect(
      await renamePasskey({
        db: env.DB,
        principalId: principalA,
        passkeyId: regB.passkeyId,
        name: "勝手な名前",
      }),
    ).toEqual({ ok: false, reason: "not_found" });

    expect(
      await renamePasskey({
        db: env.DB,
        principalId: principalB,
        passkeyId: regB.passkeyId,
        name: "   ",
      }),
    ).toEqual({ ok: false, reason: "invalid_name" });

    const rows = await listPasskeys({ db: env.DB, principalId: principalB });
    expect(rows[0]?.name).toBe("もとの名前");
  });
});

describe("/auth/passkeys routes", () => {
  it("未ログインまたは X-Tenkyu-Service なしの要求を断る", async () => {
    const noService = await SELF.fetch(BASE_URL);
    expect(noService.status).toBe(400);

    const noCookie = await SELF.fetch(BASE_URL, {
      headers: { [SERVICE_HEADER]: service },
    });
    expect(noCookie.status).toBe(401);

    const session = await createSession(principalA, "other-service");
    const wrongService = await SELF.fetch(BASE_URL, {
      headers: authHeaders(session.token, service),
    });
    expect(wrongService.status).toBe(401);
  });

  it("一覧・名前の変更・削除が自分のパスキーに対してだけ動く", async () => {
    const authA = await createFakeAuthenticator();
    const authB = await createFakeAuthenticator();
    const regA = await registerPasskey(authA, {
      sub: principalA,
      name: "古い名前",
    });
    const regB = await registerPasskey(authB, {
      sub: principalB,
      name: "B の鍵",
    });

    now += 20;
    await loginWithPasskey(authA, principalA);
    const sessionA = await createSession(principalA, service);

    // 一覧には自分のパスキーだけが出て、名前・登録日・最後に使った日が含まれる
    const listRes = await SELF.fetch(BASE_URL, {
      headers: authHeaders(sessionA.token),
    });
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("Cache-Control")).toBe("no-store");
    const listBody = (await listRes.json()) as {
      passkeys: Array<Record<string, unknown>>;
    };
    expect(listBody.passkeys).toEqual([
      {
        id: regA.passkeyId,
        name: "古い名前",
        created_at: 1_700_000_000,
        last_used_at: 1_700_000_020,
      },
    ]);

    // 自分のパスキーの名前を変更できる
    const renameRes = await SELF.fetch(`${BASE_URL}/${regA.passkeyId}`, {
      method: "PATCH",
      headers: authHeaders(sessionA.token),
      body: JSON.stringify({ name: "新しい名前" }),
    });
    expect(renameRes.status).toBe(200);

    // ほかの主体のパスキーの名前は変更できない
    const renameOtherRes = await SELF.fetch(`${BASE_URL}/${regB.passkeyId}`, {
      method: "PATCH",
      headers: authHeaders(sessionA.token),
      body: JSON.stringify({ name: "乗っ取り" }),
    });
    expect(renameOtherRes.status).toBe(404);

    // ほかの主体のパスキーは削除できない
    const deleteOtherRes = await SELF.fetch(`${BASE_URL}/${regB.passkeyId}`, {
      method: "DELETE",
      headers: authHeaders(sessionA.token),
    });
    expect(deleteOtherRes.status).toBe(404);

    // 自分のパスキーを削除できる
    const deleteRes = await SELF.fetch(`${BASE_URL}/${regA.passkeyId}`, {
      method: "DELETE",
      headers: authHeaders(sessionA.token),
    });
    expect(deleteRes.status).toBe(200);

    // 削除後は一覧が空になり、B のパスキーは残っている
    const listAfter = await SELF.fetch(BASE_URL, {
      headers: authHeaders(sessionA.token),
    });
    expect(await listAfter.json()).toEqual({ passkeys: [] });
    expect(
      await listPasskeys({ db: env.DB, principalId: principalB }),
    ).toHaveLength(1);
  });
});
