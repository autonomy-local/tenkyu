import { SELF } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import { adminHostOnly } from "../src/admin/host";
import { serveAdminUi } from "../src/admin/ui";
import { ADMIN_CSP, getAuthCsp } from "../src/csp";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const ADMIN_HOST = "admin.tenkyu.example";
const NOW = 1_700_000_000;
/** 初回の配備は Report-Only で出す（#312）。強制適用に切り替えるときは、ここと src/csp.ts の CSP_HEADER を同じ PR で変える */
const REPORT_ONLY = "Content-Security-Policy-Report-Only";
const ENFORCED = "Content-Security-Policy";

describe("Content-Security-Policy（ログイン画面）", () => {
  it.each(["/auth/login", "/auth/code", "/auth/logout"])(
    "GET %s の HTML 応答に Content-Security-Policy-Report-Only ヘッダーが付く",
    async (path) => {
      const res = await SELF.fetch(`https://example.com${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);

      const csp = res.headers.get(REPORT_ONLY);
      expect(csp).toBe(await getAuthCsp());
      expect(res.headers.get(ENFORCED)).toBeNull();
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("form-action 'self'");
      expect(csp).not.toContain("'unsafe-inline'");

      // <style> の中身と CSP の sha256 ハッシュが一致していること
      const html = await res.text();
      const styleMatch = html.match(/<style>([^<]+)<\/style>/);
      expect(styleMatch).not.toBeNull();
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(styleMatch?.[1] ?? ""),
      );
      const expectedHash = btoa(String.fromCharCode(...new Uint8Array(digest)));
      expect(csp).toContain(`style-src 'self' 'sha256-${expectedHash}'`);
    },
  );

  it("POST /auth/login のエラー再表示 HTML にも Content-Security-Policy-Report-Only ヘッダーが付く", async () => {
    const loginRes = await SELF.fetch("https://example.com/auth/login");
    const cookie = loginRes.headers.get("Set-Cookie") ?? "";
    const csrfCookie = cookie.match(/__Host-tenkyu_csrf=([^;]+)/)?.[1] ?? "";
    const body = new URLSearchParams({
      csrf_token: csrfCookie,
      email: "invalid-email",
    });
    const res = await SELF.fetch("https://example.com/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: `__Host-tenkyu_csrf=${csrfCookie}`,
      },
      body: body.toString(),
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);
    expect(res.headers.get(REPORT_ONLY)).toBe(await getAuthCsp());
  });
});

describe("Content-Security-Policy（管理画面）", () => {
  let token: string;
  let probe: Hono;

  beforeAll(async () => {
    const keys = await generateKeyPair("RS256", { extractable: true });
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: "access-1" };
    token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "access-1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setSubject("operator-1")
      .setIssuedAt(NOW)
      .setExpirationTime(NOW + 600)
      .sign(keys.privateKey);

    probe = new Hono();
    probe.use(
      "/admin/*",
      adminHostOnly(),
      accessAuth({
        teamDomain: TEAM,
        aud: AUD,
        getKey: createLocalJWKSet({ keys: [jwk] }),
        now: () => NOW * 1000,
      }),
    );
    probe.use("/admin/*", serveAdminUi());
  });

  const fakeAssets = () =>
    ({
      fetch: async (input: RequestInfo | URL) => {
        const req = input instanceof Request ? input : new Request(input);
        const path = new URL(req.url).pathname;
        if (path.endsWith(".js")) {
          return new Response("console.log('admin');", {
            headers: {
              "Content-Type": "application/javascript; charset=utf-8",
            },
          });
        }
        return new Response("<!doctype html><title>Tenkyu 管理画面</title>", {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    }) as unknown as Fetcher;

  it.each(["/admin", "/admin/", "/admin/principals/p-1"])(
    "GET %s の HTML 応答に Content-Security-Policy-Report-Only ヘッダーが付く",
    async (path) => {
      const res = await probe.request(
        `https://${ADMIN_HOST}${path}`,
        { headers: { [ACCESS_JWT_HEADER]: token } },
        { ADMIN_HOST, ASSETS: fakeAssets() },
      );
      expect(res.status).toBe(200);
      const csp = res.headers.get(REPORT_ONLY);
      expect(csp).toBe(ADMIN_CSP);
      expect(res.headers.get(ENFORCED)).toBeNull();
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("style-src 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("form-action 'self'");
      expect(csp).not.toContain("'unsafe-inline'");
    },
  );

  it("HTML 以外のアセット応答には CSP のヘッダーを付けない", async () => {
    const res = await probe.request(
      `https://${ADMIN_HOST}/admin/assets/index.js`,
      { headers: { [ACCESS_JWT_HEADER]: token } },
      { ADMIN_HOST, ASSETS: fakeAssets() },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get(REPORT_ONLY)).toBeNull();
    expect(res.headers.get(ENFORCED)).toBeNull();
  });
});
