import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CSRF_COOKIE_NAME, CSRF_FIELD_NAME } from "../src/ui/csrf";

const fetchLogin = () => SELF.fetch("https://example.com/auth/login");

describe("GET /auth/login", () => {
  it("200 と、POST のフォームを含む HTML を返す", async () => {
    const response = await fetchLogin();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/html/);
    const body = await response.text();
    expect(body.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(body).toContain('<form method="post"');
    expect(body).toMatch(/<input[^>]*name="email"[^>]*type="email"/);
  });

  it("パスキーの部品のスクリプトを含み、JavaScript がない要求でも6桁のコードへ進むフォームが返る", async () => {
    const body = await (await fetchLogin()).text();
    expect(body).toContain('id="passkey-login"');
    expect(body).toContain('<script type="module">');
    expect(body).toContain("PublicKeyCredential");
    expect(body).toContain('<form method="post" action="/auth/login">');
    expect(body).toMatch(/<input[^>]*name="email"[^>]*type="email"/);
    expect(body).toContain("確認のコードを送る");
  });

  it("パスキーの部品のスクリプトが /auth/login 以外の画面に読み込まれない", async () => {
    for (const path of ["/auth/code", "/auth/logout"]) {
      const response = await SELF.fetch(`https://example.com${path}`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body.toLowerCase()).not.toContain("<script");
      expect(body).not.toContain("passkey-login");
    }
  });

  it("共通の枠に、書き出したスタイルとスマートフォンの幅の指定が入る", async () => {
    const body = await (await fetchLogin()).text();
    expect(body).toContain('<html lang="ja">');
    expect(body).toContain('name="viewport"');
    expect(body).toMatch(/<style>[^<]+<\/style>/);
  });

  it("CSRF のトークンを、クッキーとフォームの隠し項目に同じ値で入れ、キャッシュさせない", async () => {
    const response = await fetchLogin();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const cookie = response.headers.get("Set-Cookie") ?? "";
    const cookieToken = cookie.match(
      new RegExp(`${CSRF_COOKIE_NAME}=([^;]+)`),
    )?.[1];
    expect(cookieToken).toBeTruthy();
    const body = await response.text();
    expect(body).toContain(
      `<input type="hidden" name="${CSRF_FIELD_NAME}" value="${cookieToken}"/>`,
    );
  });
});
