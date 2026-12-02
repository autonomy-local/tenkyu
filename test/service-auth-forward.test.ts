import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CONTRACT_VERSION,
  SERVICE_HEADER,
  VERIFY_RESULT_CACHE_TTL_SECONDS,
} from "../src/contract";
import { SESSION_COOKIE_NAME } from "../src/sessions/cookie";
import { SessionStore } from "../src/sessions/store";
import { CSRF_COOKIE_NAME, CSRF_FIELD_NAME } from "../src/ui/csrf";

// 仮のサービス（test/fixtures/service/）の、`/auth/*` の転送（docs/contract.md の 1.3）と、
// 検証の結果を覚えておく処理（docs/contract.md の3）

const SERVICE = "fixture";

const createSession = (ttlSeconds = 3600) =>
  new SessionStore(env.DB).create({
    sub: "p-forward",
    service: SERVICE,
    amr: "email_code",
    authTime: Math.floor(Date.now() / 1000),
    ttlSeconds,
  });

/** 仮のサービスの GET /me を、セッションのクッキーを付けて呼ぶ */
const fetchMe = (token: string) =>
  env.SERVICE.fetch("https://service.example/me", {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
  });

/** 仮のサービスの制御（Tenkyu 停止の模擬・キャッシュ設定）を切り替える */
const setServiceControl = async (body: Record<string, unknown>) => {
  const response = await env.SERVICE.fetch(
    "https://service.example/__control",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
  expect(response.status).toBe(200);
};

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM local_principals").run();
  await env.DB.prepare(
    "INSERT INTO local_principals (id, status, created_at) VALUES (?, 'active', ?)",
  )
    .bind("p-forward", Math.floor(Date.now() / 1000))
    .run();
});

afterEach(async () => {
  await setServiceControl({ mode: "reset" });
});

describe("仮のサービスの値", () => {
  it("ビルドせずに書いた値が、src/ の正本と同じ", async () => {
    const response = await env.SERVICE.fetch(
      "https://service.example/__config",
    );
    expect(await response.json()).toEqual({
      service: SERVICE,
      serviceHeader: SERVICE_HEADER,
      sessionCookieName: SESSION_COOKIE_NAME,
      verifyResultCacheTtlSeconds: VERIFY_RESULT_CACHE_TTL_SECONDS,
    });
  });
});

describe("仮のサービスの /auth/* の転送", () => {
  it("/auth/login で Tenkyu のログインの画面を返す", async () => {
    const response = await env.SERVICE.fetch(
      "https://service.example/auth/login",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/html/);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    // Tenkyu が付けた CSRF のクッキーが、利用者まで届く
    expect(response.headers.get("Set-Cookie") ?? "").toContain(
      `${CSRF_COOKIE_NAME}=`,
    );
    const body = await response.text();
    expect(body.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(body).toContain('<form method="post"');
    expect(body).toMatch(/<input[^>]*name="email"[^>]*type="email"/);
  });

  it("要求元のヘッダーを付けて転送するので、利用者が付けなくても POST /auth/logout が通る", async () => {
    const { token } = await createSession();
    const csrf = "csrf-token-for-forward";
    const body = new URLSearchParams({ [CSRF_FIELD_NAME]: csrf });
    const response = await env.SERVICE.fetch(
      "https://service.example/auth/logout",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: `${CSRF_COOKIE_NAME}=${csrf}; ${SESSION_COOKIE_NAME}=${token}`,
        },
        body,
      },
    );
    expect(response.status).toBe(200);
    expect(await new SessionStore(env.DB).verify(token, SERVICE)).toMatchObject(
      { valid: false, reason: "revoked" },
    );
  });

  it("利用者が付けた要求元のヘッダーは、このサービスの識別子で上書きする", async () => {
    // 別のサービス（engawa）を名乗っても、fixture のセッションとして失効する
    const { token } = await createSession();
    const csrf = "csrf-token-for-forward";
    const response = await env.SERVICE.fetch(
      "https://service.example/auth/logout",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: `${CSRF_COOKIE_NAME}=${csrf}; ${SESSION_COOKIE_NAME}=${token}`,
          [SERVICE_HEADER]: "engawa",
        },
        body: new URLSearchParams({ [CSRF_FIELD_NAME]: csrf }),
      },
    );
    expect(response.status).toBe(200);
    expect(await new SessionStore(env.DB).verify(token, SERVICE)).toMatchObject(
      { valid: false, reason: "revoked" },
    );
  });
});

describe("仮のサービスの、検証の結果を覚えておく処理", () => {
  it("同じクッキーで2回検証すると、2回目は Tenkyu を呼ばない", async () => {
    const { token, expiresAt } = await createSession();

    const first = await fetchMe(token);
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Fixture-Cache")).toBe("miss");
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({
      valid: true,
      sub: "p-forward",
      service: SERVICE,
      expires_at: expiresAt,
      version: CONTRACT_VERSION,
    });

    // Tenkyu の側で失効させても、覚えておく時間の間は覚えた結果を返す（= Tenkyu を呼んでいない）
    await new SessionStore(env.DB).logout(token, SERVICE);

    const second = await fetchMe(token);
    expect(second.status).toBe(200);
    expect(second.headers.get("X-Fixture-Cache")).toBe("hit");
    expect(await second.json()).toEqual(firstBody);
  });

  it("失敗の結果は覚えず、毎回 Tenkyu に聞く", async () => {
    for (let i = 0; i < 2; i++) {
      const response = await fetchMe("no-such-token");
      expect(response.status).toBe(401);
      expect(response.headers.get("X-Fixture-Cache")).toBe("miss");
      expect(await response.json()).toEqual({
        valid: false,
        reason: "unknown",
        version: CONTRACT_VERSION,
      });
    }
  });

  it("セッションの期限を過ぎたら、覚えた結果を使わず Tenkyu に聞き直す", async () => {
    // 作ってすぐの検証が期限に当たらないよう、2秒にする
    const { token, expiresAt } = await createSession(2);
    const first = await fetchMe(token);
    expect(first.headers.get("X-Fixture-Cache")).toBe("miss");
    expect((await first.json()) as { valid: boolean }).toMatchObject({
      valid: true,
    });

    // expires_at（秒）を過ぎるまで待つ
    await new Promise((resolve) =>
      setTimeout(resolve, expiresAt * 1000 - Date.now() + 100),
    );

    const second = await fetchMe(token);
    expect(second.headers.get("X-Fixture-Cache")).toBe("miss");
    expect(await second.json()).toEqual({
      valid: false,
      reason: "expired",
      version: CONTRACT_VERSION,
    });
  });

  it("クッキーがなければ Tenkyu を呼ばずに 401", async () => {
    const response = await env.SERVICE.fetch("https://service.example/me");
    expect(response.status).toBe(401);
    expect(response.headers.get("X-Fixture-Cache")).toBe("none");
  });

  it("Tenkyu が応えないとき、覚えておいた時間の内は操作が通り、過ぎたら断られる", async () => {
    await setServiceControl({ cacheTtlMs: 300 });
    const { token } = await createSession();

    // 1回目：Tenkyu で検証し、結果を覚えておく
    const first = await fetchMe(token);
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Fixture-Cache")).toBe("miss");

    // Tenkyu を止めたことにする
    await setServiceControl({ mode: "down" });

    // 覚えておいた時間の内は、Tenkyu を呼ばずに操作が通る
    const withinTtl = await fetchMe(token);
    expect(withinTtl.status).toBe(200);
    expect(withinTtl.headers.get("X-Fixture-Cache")).toBe("hit");

    // 覚えておいた時間を過ぎるまで待つ
    await new Promise((resolve) => setTimeout(resolve, 350));

    // 過ぎたら Tenkyu に聞きに行き、応えないので断られる
    const afterTtl = await fetchMe(token);
    expect(afterTtl.status).toBe(401);
    expect(afterTtl.headers.get("X-Fixture-Cache")).toBe("miss");
    expect(await afterTtl.json()).toEqual({
      valid: false,
      reason: "unknown",
    });

    // 失敗の結果は覚えないため、Tenkyu が戻れば再び通る
    await setServiceControl({ mode: "normal" });
    const recovered = await fetchMe(token);
    expect(recovered.status).toBe(200);
    expect(recovered.headers.get("X-Fixture-Cache")).toBe("miss");
  });
});
