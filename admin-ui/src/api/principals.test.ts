import { describe, expect, it } from "vitest";
import {
  type FetchLike,
  formatTimestamp,
  searchPrincipals,
} from "./principals";

describe("admin-ui principals API client", () => {
  it("内部 ID で口を呼んで検索結果を返す", async () => {
    let calledUrl = "";
    const mockFetch: FetchLike = async (url) => {
      calledUrl = url;
      return new Response(
        JSON.stringify({
          principals: [
            {
              id: "p-1",
              identities: [
                {
                  provider: "email_code",
                  created_at: 1_700_000_000,
                  disabled_at: null,
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const result = await searchPrincipals("id", " p-1 ", mockFetch);
    expect(calledUrl).toBe("/admin/api/principals?id=p-1");
    expect(result).toEqual({
      ok: true,
      principals: [
        {
          id: "p-1",
          identities: [
            {
              provider: "email_code",
              created_at: 1_700_000_000,
              disabled_at: null,
            },
          ],
        },
      ],
    });
  });

  it("メールアドレスで口を呼んで検索結果を返す", async () => {
    let calledUrl = "";
    const mockFetch: FetchLike = async (url) => {
      calledUrl = url;
      return new Response(JSON.stringify({ principals: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const result = await searchPrincipals(
      "email",
      "alice@example.org",
      mockFetch,
    );
    expect(calledUrl).toBe("/admin/api/principals?email=alice%40example.org");
    expect(result).toEqual({ ok: true, principals: [] });
  });

  it("空文字・API エラー・通信エラー時は ok: false を返す", async () => {
    const emptyId = await searchPrincipals("id", "   ", async () => {
      throw new Error("should not be called");
    });
    expect(emptyId.ok).toBe(false);

    const apiError = await searchPrincipals("id", "p-1", async () => {
      return new Response(JSON.stringify({ error: "不正な要求" }), {
        status: 400,
      });
    });
    expect(apiError).toEqual({ ok: false, error: "不正な要求" });

    const networkError = await searchPrincipals("email", "a@b.c", async () => {
      throw new Error("network down");
    });
    expect(networkError.ok).toBe(false);
  });

  it("UNIX エポック秒を日本時間の文字列にする", () => {
    const formatted = formatTimestamp(1_700_000_000);
    expect(formatted).toMatch(/2023/);
  });
});
