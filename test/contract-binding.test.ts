import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { CONTRACT_VERSION } from "../src/contract";
import { SessionStore } from "../src/sessions/store";

// 仮のサービス（test/fixtures/service/）から Service Binding で、検証とログアウトの口（docs/contract.md の 1.1、1.2）を呼ぶ
const call = (path: "/check" | "/logout", token: string) =>
  env.SERVICE.fetch(`https://service.example${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });

const createSession = (service = "fixture") =>
  new SessionStore(env.DB).create({
    sub: "p-binding",
    service,
    amr: "email_code",
    authTime: Math.floor(Date.now() / 1000),
    ttlSeconds: 3600,
  });

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM principal_profiles").run();
  await env.DB.prepare("DELETE FROM local_principals").run();
  await env.DB.prepare(
    "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
  )
    .bind("p-binding", Math.floor(Date.now() / 1000))
    .run();
});

describe("Service Binding での検証とログアウト", () => {
  it("検証→ログアウト→検証の失敗が通る", async () => {
    const { token, expiresAt } = await createSession();

    const first = await call("/check", token);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      valid: true,
      sub: "p-binding",
      service: "fixture",
      amr: "email_code",
      expires_at: expiresAt,
      version: CONTRACT_VERSION,
    });

    const logout = await call("/logout", token);
    expect(logout.status).toBe(200);
    expect(await logout.json()).toEqual({
      revoked: true,
      version: CONTRACT_VERSION,
    });

    const second = await call("/check", token);
    expect(await second.json()).toEqual({
      valid: false,
      reason: "revoked",
      version: CONTRACT_VERSION,
    });
  });

  it("表示名を持つ主体のセッションを検証したとき、応答に name が含まれる", async () => {
    await env.DB.prepare(
      "INSERT INTO principal_profiles (sub, name, updated_at) VALUES (?, ?, ?)",
    )
      .bind("p-binding", "山田 花子", 1_700_000_000)
      .run();
    const { token, expiresAt } = await createSession();

    const res = await call("/check", token);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      valid: true,
      sub: "p-binding",
      name: "山田 花子",
      service: "fixture",
      amr: "email_code",
      expires_at: expiresAt,
      version: 1,
    });
  });

  it("表示名を持たない主体のセッションを検証した場合は、name の項目が省かれ version は 1 のまま", async () => {
    const { token } = await createSession();
    const res = await call("/check", token);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.valid).toBe(true);
    expect(body.version).toBe(1);
    expect("name" in body).toBe(false);
  });

  it("検証の返り値に連絡先の項目がない", async () => {
    const { token } = await createSession();
    const body = (await (await call("/check", token)).json()) as Record<
      string,
      unknown
    >;
    expect(body.valid).toBe(true);
    // 返す項目は約束（docs/contract.md の 1.1）のものだけ
    expect(Object.keys(body).sort()).toEqual(
      [
        "amr",
        "assurance",
        "auth_time",
        "expires_at",
        "service",
        "sub",
        "valid",
        "version",
      ].sort(),
    );
    // 連絡先らしい名前の項目も、メールアドレスらしい値もない（`amr` の値 `email_code` は手段の名前なので項目名だけを見る）
    for (const key of Object.keys(body)) {
      expect(key).not.toMatch(/mail|phone|tel|address|contact/i);
    }
    expect(JSON.stringify(body)).not.toContain("@");
  });

  it("別のサービスのセッションは unknown になり、ログアウトもできない", async () => {
    const { token } = await createSession("engawa");
    expect(await (await call("/check", token)).json()).toEqual({
      valid: false,
      reason: "unknown",
      version: CONTRACT_VERSION,
    });
    expect(await (await call("/logout", token)).json()).toEqual({
      revoked: false,
      version: CONTRACT_VERSION,
    });
  });

  it("知らないトークン・空のトークンは unknown", async () => {
    for (const token of ["no-such-token", ""]) {
      expect(await (await call("/check", token)).json()).toEqual({
        valid: false,
        reason: "unknown",
        version: CONTRACT_VERSION,
      });
    }
  });
});

describe("検証とログアウトの口（直接）", () => {
  it("形の崩れた要求は unknown・revoked: false を返し、キャッシュさせない", async () => {
    const { app } = await import("../src/index");
    for (const body of [
      "not json",
      "null",
      '{"token":1,"service":"x"}',
      '{"token":"t","service":""}',
    ]) {
      const verify = await app.request(
        "/sessions/verify",
        {
          method: "POST",
          body,
          headers: { "Content-Type": "application/json" },
        },
        env,
      );
      expect(verify.status).toBe(200);
      expect(verify.headers.get("Cache-Control")).toBe("no-store");
      expect(await verify.json()).toEqual({
        valid: false,
        reason: "unknown",
        version: CONTRACT_VERSION,
      });
      const logout = await app.request(
        "/sessions/logout",
        {
          method: "POST",
          body,
          headers: { "Content-Type": "application/json" },
        },
        env,
      );
      expect(await logout.json()).toEqual({
        revoked: false,
        version: CONTRACT_VERSION,
      });
    }
  });

  it("GET では呼べない", async () => {
    const { app } = await import("../src/index");
    const response = await app.request("/sessions/verify", {}, env);
    expect(response.status).toBe(404);
  });
});
