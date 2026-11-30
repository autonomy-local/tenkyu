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

  it("返す HTML に <script> を含まない", async () => {
    const body = await (await fetchLogin()).text();
    expect(body.toLowerCase()).not.toContain("<script");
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
