import { describe, expect, it } from "vitest";
import { disableIdentity, fetchPrincipalIdentities } from "./identities";
import type { FetchLike } from "./principals";

describe("admin-ui identities API client", () => {
  it("主体の認証の手段一覧の口を呼んで結果を返す", async () => {
    let calledUrl = "";
    let calledMethod = "";
    const mockFetch: FetchLike = async (url, init) => {
      calledUrl = url;
      calledMethod = init?.method ?? "GET";
      return new Response(
        JSON.stringify({
          identities: [
            {
              id: "id-1",
              provider: "email_code",
              created_at: 1_700_000_000,
              disabled_at: null,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const result = await fetchPrincipalIdentities(" p-1 ", mockFetch);
    expect(calledUrl).toBe("/admin/api/principals/p-1/identities");
    expect(calledMethod).toBe("GET");
    expect(result).toEqual({
      ok: true,
      identities: [
        {
          id: "id-1",
          provider: "email_code",
          created_at: 1_700_000_000,
          disabled_at: null,
        },
      ],
    });
  });

  it("無効化の口を POST で呼んで結果を返す", async () => {
    let calledUrl = "";
    let calledMethod = "";
    const mockFetch: FetchLike = async (url, init) => {
      calledUrl = url;
      calledMethod = init?.method ?? "";
      return new Response(JSON.stringify({ disabled: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const result = await disableIdentity(" id-1 ", mockFetch);
    expect(calledUrl).toBe("/admin/api/identities/id-1/disable");
    expect(calledMethod).toBe("POST");
    expect(result).toEqual({ ok: true, disabled: true });
  });

  it("空文字・API エラー・通信エラー時は ok: false を返す", async () => {
    const empty = await disableIdentity("  ", async () => {
      throw new Error("should not be called");
    });
    expect(empty.ok).toBe(false);

    const apiError = await disableIdentity("id-1", async () => {
      return new Response(JSON.stringify({ error: "forbidden" }), {
        status: 403,
      });
    });
    expect(apiError).toEqual({ ok: false, error: "forbidden" });

    const networkError = await fetchPrincipalIdentities("p-1", async () => {
      throw new Error("network down");
    });
    expect(networkError.ok).toBe(false);
  });
});
