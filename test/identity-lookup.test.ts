import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { CONTRACT_VERSION } from "../src/contract";
import { app } from "../src/index";

const EMAIL = "invited@example.org";

const post = (path: string, body: unknown, bindings: object = env) =>
  app.request(
    `/identities/${path}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    bindings,
  );

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM auth_events"),
  ]);
  const res = await post("register", {
    email: EMAIL,
    principalId: "p-1",
    service: "fixture",
  });
  expect(res.status).toBe(200);
});

describe("POST /identities/lookup", () => {
  it("許可したサービスが登録済みのメールアドレスを送ったとき、大文字・小文字と前後の空白を区別せず主体の ID を返す", async () => {
    const res = await post("lookup", {
      email: "  Invited@Example.ORG ",
      service: "fixture",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      principalId: "p-1",
      version: CONTRACT_VERSION,
    });
  });

  it("結び付けが無い場合と無効化済みの場合は、同じく null を返す", async () => {
    const expected = { ok: true, principalId: null, version: CONTRACT_VERSION };
    const missing = await post("lookup", {
      email: "nobody@example.org",
      service: "fixture",
    });
    expect(await missing.json()).toEqual(expected);

    await env.DB.prepare("UPDATE identities SET disabled_at = 1").run();
    const disabled = await post("lookup", { email: EMAIL, service: "fixture" });
    expect(await disabled.json()).toEqual(expected);
  });

  it("許可していないサービスと、許可の設定が無い場合は、403 で拒み主体の ID を返さない", async () => {
    for (const res of [
      await post("lookup", { email: EMAIL, service: "engawa" }),
      await post(
        "lookup",
        { email: EMAIL, service: "fixture" },
        { ...env, IDENTITY_REGISTER_ALLOWED_SERVICES: undefined },
      ),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        ok: false,
        reason: "forbidden",
        version: CONTRACT_VERSION,
      });
    }
  });

  it("形の崩れた要求の場合は、400 を返す", async () => {
    for (const body of [
      "not json",
      "null",
      { service: "fixture" },
      { email: EMAIL },
      { email: "no-at", service: "fixture" },
    ]) {
      expect((await post("lookup", body)).status).toBe(400);
    }
  });
});
