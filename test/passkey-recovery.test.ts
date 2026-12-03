import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SERVICE_HEADER } from "../src/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { hashCode } from "../src/verifiers/email-code/code";
import { hashDestination } from "../src/verifiers/email-code/issue";
import {
  createAuthenticationOptions,
  verifyAuthentication,
} from "../src/verifiers/passkey/authenticate";
import { listPasskeys } from "../src/verifiers/passkey/manage";
import {
  createRegistrationOptions,
  PASSKEY_PROVIDER,
  type RelyingParty,
  verifyRegistration,
} from "../src/verifiers/passkey/register";
import { createFakeAuthenticator } from "./fakes/authenticator";

const ORIGIN = "https://example.com";
const SERVICE = "engawa";
const EMAIL = "recovery@example.jp";
const TEST_CODE = "654321";
const RP: RelyingParty = {
  id: "example.com",
  name: "Tenkyu",
  origins: [ORIGIN],
};

const hiddenFields = (html: string): Record<string, string> => {
  const fields: Record<string, string> = {};
  for (const match of html.matchAll(
    /<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g,
  )) {
    fields[match[1]] = match[2].replace(/&amp;/g, "&");
  }
  return fields;
};

class Browser {
  readonly cookies = new Map<string, string>();

  async request(
    path: string,
    init: {
      method?: string;
      form?: Record<string, string>;
      json?: unknown;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      [SERVICE_HEADER]: SERVICE,
      ...init.headers,
    };
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    }
    let body: string | undefined;
    if (init.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(init.form).toString();
    } else if (init.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.json);
    }
    const response = await SELF.fetch(`${ORIGIN}${path}`, {
      method: init.method ?? "GET",
      headers,
      body,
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
}

const seedEmailPrincipal = async (principalId: string, email: string) => {
  const now = Math.floor(Date.now() / 1000);
  const subject = await hashDestination(email, env.EMAIL_HASH_KEY);
  await env.DB.prepare(
    "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
  )
    .bind(principalId, now)
    .run();
  await env.DB.prepare(
    "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES (?, ?, 'email_code', ?, ?)",
  )
    .bind(`id-${principalId}`, principalId, subject, now)
    .run();
};

const clearTables = async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_events"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM passkey_challenges"),
    env.DB.prepare("DELETE FROM passkeys"),
    env.DB.prepare("DELETE FROM email_codes"),
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM principal_profiles"),
    env.DB.prepare("DELETE FROM local_principals"),
  ]);
};

const replaceLatestCode = async (email: string, code: string) => {
  const destinationHash = await hashDestination(email, env.EMAIL_HASH_KEY);
  const codeHash = await hashCode(code, env.EMAIL_HASH_KEY);
  await env.DB.prepare(
    "UPDATE email_codes SET code_hash = ? WHERE destination_hash = ?",
  )
    .bind(codeHash, destinationHash)
    .run();
};

beforeEach(clearTables);
afterEach(clearTables);

describe("6桁コードでログインした後の新しいパスキー登録", () => {
  it("/auth/login に端末をなくしたとき用のパスキー登録導線がある", async () => {
    const res = await SELF.fetch(`${ORIGIN}/auth/login?return_to=%2Fmypage`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(
      `/auth/login?return_to=${encodeURIComponent("/auth/passkeys/register?return_to=%2Fmypage")}`,
    );
  });

  it("未ログインでは /auth/passkeys/register 系の口にアクセスできない", async () => {
    const browser = new Browser();
    expect((await browser.request("/auth/passkeys/register")).status).toBe(401);
    expect(
      (
        await browser.request("/auth/passkeys/register/options", {
          method: "POST",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await browser.request("/auth/passkeys/register/verify", {
          method: "POST",
          json: { response: {} },
        })
      ).status,
    ).toBe(401);
  });

  it("6桁のコードでログインしたあと、既存のパスキーを残したまま新しいパスキーを登録できる", async () => {
    const principalId = "principal-recovery-1";
    await seedEmailPrincipal(principalId, EMAIL);

    // 紛失した古い端末のパスキーを1つ登録しておく
    const oldAuthenticator = await createFakeAuthenticator();
    const oldOpts = await createRegistrationOptions({
      db: env.DB,
      rp: RP,
      principalId,
      userName: "やまだ",
    });
    const oldAttestation = await oldAuthenticator.register({
      challenge: oldOpts.challenge,
      origin: ORIGIN,
      rpId: RP.id,
    });
    const oldReg = await verifyRegistration({
      db: env.DB,
      rp: RP,
      principalId,
      response: oldAttestation,
      name: "古い端末",
    });
    expect(oldReg.ok).toBe(true);

    // 1. ログイン画面から回復導線（return_to=/auth/passkeys/register）でメールアドレス送信
    const browser = new Browser();
    const loginRes = await browser.submit(
      "/auth/login?return_to=%2Fauth%2Fpasskeys%2Fregister",
      "/auth/login",
      { email: EMAIL },
    );
    expect(loginRes.status).toBe(303);
    expect(loginRes.headers.get("Location")).toBe("/auth/code");

    // 2. 6桁の確認コードでログインする → /auth/passkeys/register へ案内される
    await replaceLatestCode(EMAIL, TEST_CODE);
    const codeRes = await browser.submit("/auth/code", "/auth/code", {
      code: TEST_CODE,
    });
    expect(codeRes.status).toBe(303);
    const nextPath = codeRes.headers.get("Location") ?? "";
    expect(nextPath).toBe("/auth/passkeys/register");
    expect(browser.cookies.get(SESSION_COOKIE_NAME)).toBeTruthy();

    // 3. パスキー登録画面が表示され、/auth/passkeys への導線も含む
    const registerPageRes = await browser.request(nextPath);
    expect(registerPageRes.status).toBe(200);
    expect(registerPageRes.headers.get("Cache-Control")).toBe("no-store");
    const registerHtml = await registerPageRes.text();
    expect(registerHtml).toContain("新しいパスキーの登録");
    expect(registerHtml).toContain('id="passkey-register"');
    expect(registerHtml).toContain("/auth/passkeys/register/options");
    expect(registerHtml).toContain("/auth/passkeys/register/verify");

    // 4. 新しい端末で登録オプション取得 → WebAuthn 作成 → 登録検証
    const optionsRes = await browser.request(
      "/auth/passkeys/register/options",
      {
        method: "POST",
      },
    );
    expect(optionsRes.status).toBe(200);
    expect(optionsRes.headers.get("Cache-Control")).toBe("no-store");
    const creationOptions = (await optionsRes.json()) as {
      challenge: string;
      excludeCredentials?: Array<{ id: string }>;
    };
    expect(creationOptions.excludeCredentials?.map((c) => c.id)).toContain(
      oldAttestation.id,
    );

    const newAuthenticator = await createFakeAuthenticator();
    const newAttestation = await newAuthenticator.register({
      challenge: creationOptions.challenge,
      origin: ORIGIN,
      rpId: RP.id,
    });

    const verifyRes = await browser.request("/auth/passkeys/register/verify", {
      method: "POST",
      json: { response: newAttestation, name: "新しいスマートフォン" },
    });
    expect(verifyRes.status).toBe(201);
    const verifyBody = (await verifyRes.json()) as {
      ok: boolean;
      passkeyId: string;
      credentialId: string;
    };
    expect(verifyBody.ok).toBe(true);
    expect(verifyBody.credentialId).toBe(newAttestation.id);

    // 5. 古いパスキーは自動で無効化されず、新旧両方が残っている
    const savedPasskeys = await listPasskeys({ db: env.DB, principalId });
    expect(savedPasskeys).toHaveLength(2);
    expect(savedPasskeys.map((p) => p.name)).toEqual(
      expect.arrayContaining(["古い端末", "新しいスマートフォン"]),
    );

    // 6. 登録した新しいパスキーで実際に認証できる
    const authOpts = await createAuthenticationOptions({
      db: env.DB,
      rp: { id: RP.id },
    });
    const assertion = await newAuthenticator.authenticate({
      challenge: authOpts.challenge,
      origin: ORIGIN,
      rpId: RP.id,
    });
    const authResult = await verifyAuthentication({
      db: env.DB,
      rp: { id: RP.id, origins: RP.origins },
      service: SERVICE,
      response: assertion,
    });
    expect(authResult.ok).toBe(true);
    if (authResult.ok) {
      expect(authResult.principalId).toBe(principalId);
    }

    // 7. auth_events にパスキー登録の成功が記録されている
    const { results: events } = await env.DB.prepare(
      "SELECT event_type, amr, result FROM auth_events WHERE sub = ? AND amr = ? ORDER BY created_at ASC",
    )
      .bind(principalId, PASSKEY_PROVIDER)
      .all<{ event_type: string; amr: string; result: string }>();
    expect(
      events.some(
        (e) => e.event_type === "code_verify" && e.result === "success",
      ),
    ).toBe(true);
  });

  it("同じパスキーの二重登録は 409、不正な登録応答は 400 で断る", async () => {
    const principalId = "principal-recovery-2";
    await seedEmailPrincipal(principalId, EMAIL);

    const browser = new Browser();
    await browser.submit(
      "/auth/login?return_to=%2Fauth%2Fpasskeys%2Fregister",
      "/auth/login",
      { email: EMAIL },
    );
    await replaceLatestCode(EMAIL, TEST_CODE);
    await browser.submit("/auth/code", "/auth/code", { code: TEST_CODE });

    const invalidRes = await browser.request("/auth/passkeys/register/verify", {
      method: "POST",
      json: { name: "不正" },
    });
    expect(invalidRes.status).toBe(400);

    const optsRes = await browser.request("/auth/passkeys/register/options", {
      method: "POST",
    });
    const opts = (await optsRes.json()) as { challenge: string };
    const authn = await createFakeAuthenticator();
    const attestation = await authn.register({
      challenge: opts.challenge,
      origin: ORIGIN,
      rpId: RP.id,
    });

    const first = await browser.request("/auth/passkeys/register/verify", {
      method: "POST",
      json: { response: attestation },
    });
    expect(first.status).toBe(201);

    // 同じ資格情報を別のチャレンジで再登録しようとすると 409
    const optsRes2 = await browser.request("/auth/passkeys/register/options", {
      method: "POST",
    });
    const opts2 = (await optsRes2.json()) as { challenge: string };
    const duplicateAttestation = await authn.register({
      challenge: opts2.challenge,
      origin: ORIGIN,
      rpId: RP.id,
      credentialId: attestation.id,
    });
    const second = await browser.request("/auth/passkeys/register/verify", {
      method: "POST",
      json: { response: duplicateAttestation },
    });
    expect(second.status).toBe(409);
  });
});
