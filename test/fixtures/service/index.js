// テスト用の仮のサービス（engawa や Bunko の代わり）。Service Binding（TENKYU）で Tenkyu を呼ぶ。
// vitest.config.ts の miniflare.workers で、ビルドせずにそのまま読み込む。
// ビルドしないので src/ を import できない。次の値は src/ の正本に合わせ、test/service-auth-forward.test.ts で確かめる

/** このサービスの識別子（docs/contract.md の 1.1〜1.3 の `service`） */
const SERVICE = "fixture";
/** `/auth/*` の転送で要求元を伝えるヘッダー（src/contract の SERVICE_HEADER） */
const SERVICE_HEADER = "X-Tenkyu-Service";
/** セッションのクッキーの名前（src/sessions/cookie.ts の SESSION_COOKIE_NAME） */
const SESSION_COOKIE_NAME = "__Host-tenkyu_session";
/** 検証の結果を覚えておいてよい秒数（src/contract の VERIFY_RESULT_CACHE_TTL_SECONDS、docs/contract.md の3） */
const VERIFY_RESULT_CACHE_TTL_SECONDS = 60;

/**
 * 検証の結果を覚えておく所（トークン → { result, until }）。until はミリ秒。
 * 有効（valid: true）の結果だけを覚える。失敗は覚えず、次の要求で Tenkyu に聞き直す
 */
const verifyCache = new Map();
/** Tenkyu を止めたことにする切り替え（テストの POST /__control で変える） */
let tenkyuMode = "normal";
/** テストでキャッシュの期限切れをすぐ確かめられるよう、既定は TTL（60秒）にして上書き可能にする */
let cacheTtlMs = VERIFY_RESULT_CACHE_TTL_SECONDS * 1000;

/** 要求の Cookie のヘッダーから、セッションのトークンを読む。なければ null */
const readSessionCookie = (request) => {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const pair of header.split(";")) {
    const index = pair.indexOf("=");
    if (index === -1) continue;
    if (pair.slice(0, index).trim() !== SESSION_COOKIE_NAME) continue;
    const value = pair.slice(index + 1).trim();
    return value === "" ? null : value;
  }
  return null;
};

/**
 * トークンを Tenkyu の検証の口で確かめる。覚えておいてよい時間の間は、Tenkyu を呼ばずに覚えた結果を返す。
 * 覚える期限は、覚えてから TTL 秒後と、セッションの期限（expires_at）の早いほう
 */
const verifyWithCache = async (env, token) => {
  const now = Date.now();
  const cached = verifyCache.get(token);
  if (cached && now < cached.until) return { result: cached.result, hit: true };
  verifyCache.delete(token);

  let response;
  try {
    if (tenkyuMode === "down") {
      response = new Response("Service Unavailable", { status: 503 });
    } else {
      response = await env.TENKYU.fetch(
        "https://tenkyu.internal/sessions/verify",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, service: SERVICE }),
        },
      );
    }
  } catch {
    return { result: { valid: false, reason: "unknown" }, hit: false };
  }
  if (!response.ok) {
    return { result: { valid: false, reason: "unknown" }, hit: false };
  }
  const result = await response.json();
  if (result.valid === true) {
    const until = Math.min(now + cacheTtlMs, result.expires_at * 1000);
    verifyCache.set(token, { result, until });
  }
  return { result, hit: false };
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/__config") {
      // 上の値が src/ の正本と食い違っていないかを、テストから確かめるための口
      return Response.json({
        service: SERVICE,
        serviceHeader: SERVICE_HEADER,
        sessionCookieName: SESSION_COOKIE_NAME,
        verifyResultCacheTtlSeconds: VERIFY_RESULT_CACHE_TTL_SECONDS,
      });
    }
    if (request.method === "POST" && url.pathname === "/__control") {
      const body = await request.json();
      if (body.mode === "reset") {
        tenkyuMode = "normal";
        cacheTtlMs = VERIFY_RESULT_CACHE_TTL_SECONDS * 1000;
        verifyCache.clear();
      } else if (body.mode === "normal" || body.mode === "down") {
        tenkyuMode = body.mode;
      } else if (body.mode !== undefined) {
        return Response.json({ error: "unknown_mode" }, { status: 400 });
      }
      if (body.cacheTtlMs !== undefined) {
        cacheTtlMs = Number(body.cacheTtlMs);
      }
      return Response.json({ mode: tenkyuMode, cacheTtlMs });
    }
    if (url.pathname.startsWith("/auth/")) {
      // ログインの画面と流れ（docs/contract.md の 1.3）は、元の要求をそのまま Tenkyu に転送し、応答もそのまま返す。
      // 要求元のヘッダーは利用者が付けたものを使わず、このサービスの識別子で上書きする。
      // リダイレクトはたどらず、Set-Cookie ごと利用者に返す
      const headers = new Headers(request.headers);
      headers.set(SERVICE_HEADER, SERVICE);
      return env.TENKYU.fetch(
        new Request(request, { headers, redirect: "manual" }),
      );
    }
    if (request.method === "GET" && url.pathname === "/me") {
      // ブラウザのクッキーで、ログイン済みかを確かめる（検証の結果を覚えておく）。
      // X-Fixture-Cache で、覚えた結果を使ったか（hit）、Tenkyu に聞いたか（miss）をテストに見せる
      const token = readSessionCookie(request);
      if (!token) {
        return Response.json(
          { valid: false, reason: "unknown" },
          { status: 401, headers: { "X-Fixture-Cache": "none" } },
        );
      }
      const { result, hit } = await verifyWithCache(env, token);
      return Response.json(result, {
        status: result.valid === true ? 200 : 401,
        headers: { "X-Fixture-Cache": hit ? "hit" : "miss" },
      });
    }
    if (url.pathname === "/tenkyu/healthz") {
      // Service Binding の URL のホストは使われない。パスだけが Tenkyu に届く
      const response = await env.TENKYU.fetch(
        "https://tenkyu.internal/healthz",
      );
      return new Response(await response.text(), { status: response.status });
    }
    if (url.pathname.startsWith("/tenkyu/admin/")) {
      // 利用者向けの入口から管理の口を呼んでみる（届かないことを確かめる）
      const response = await env.TENKYU.fetch(
        `https://tenkyu.internal${url.pathname.slice("/tenkyu".length)}`,
      );
      return new Response(await response.text(), { status: response.status });
    }
    if (
      request.method === "POST" &&
      (url.pathname === "/check" || url.pathname === "/logout")
    ) {
      // 利用者が出したトークン（Authorization: Bearer）を、Tenkyu の検証・ログアウトの口に問い合わせる
      const auth = request.headers.get("Authorization") ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const path = url.pathname === "/check" ? "verify" : "logout";
      const response = await env.TENKYU.fetch(
        `https://tenkyu.internal/sessions/${path}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, service: "fixture" }),
        },
      );
      return new Response(await response.text(), {
        status: response.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (request.method === "POST" && url.pathname === "/register-identity") {
      // Tenkyu の identity 事前登録の口（docs/contract.md の 1.4）を Service Binding で呼ぶ
      const body = await request.text();
      const response = await env.TENKYU.fetch(
        "https://tenkyu.internal/identities/register",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        },
      );
      return new Response(await response.text(), {
        status: response.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};
