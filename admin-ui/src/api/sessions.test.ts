import { describe, expect, it } from "vitest";
import type { FetchLike } from "./principals";
import { fetchPrincipalSessions, revokeSession } from "./sessions";

describe("admin-ui sessions API client", () => {
  it("主体のセッション一覧の口を呼んで結果を返す", async () => {
    let calledUrl = "";
    let calledMethod = "";
    const mockFetch: FetchLike = async (url, init) => {
      calledUrl = url;
      calledMethod = init?.method ?? "GET";
      return new Response(
        JSON.stringify({
          sessions: [
            {
              id: "sess-1",
              service: "engawa",
              amr: "passkey",
              auth_time: 1_700_000_000,
              created_at: 1_700_000_000,
              last_active_at: 1_700_010_000,
              expires_at: 1_700_100_000,
              revoked_at: null,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const result = await fetchPrincipalSessions(" p-1 ", mockFetch);
    expect(calledUrl).toBe("/admin/api/principals/p-1/sessions");
    expect(calledMethod).toBe("GET");
    expect(result).toEqual({
      ok: true,
      sessions: [
        {
          id: "sess-1",
          service: "engawa",
          amr: "passkey",
          auth_time: 1_700_000_000,
          created_at: 1_700_000_000,
          last_active_at: 1_700_010_000,
          expires_at: 1_700_100_000,
          revoked_at: null,
        },
      ],
    });
  });

  it("失効の口を POST で呼んで結果を返す", async () => {
    let calledUrl = "";
    let calledMethod = "";
    const mockFetch: FetchLike = async (url, init) => {
      calledUrl = url;
      calledMethod = init?.method ?? "";
      return new Response(JSON.stringify({ revoked: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const result = await revokeSession(" sess-1 ", mockFetch);
    expect(calledUrl).toBe("/admin/api/sessions/sess-1/revoke");
    expect(calledMethod).toBe("POST");
    expect(result).toEqual({ ok: true, revoked: true });
  });

  it("空文字・API エラー・通信エラー時は ok: false を返す", async () => {
    const empty = await revokeSession("  ", async () => {
      throw new Error("should not be called");
    });
    expect(empty.ok).toBe(false);

    const apiError = await revokeSession("sess-1", async () => {
      return new Response(JSON.stringify({ error: "forbidden" }), {
        status: 403,
      });
    });
    expect(apiError).toEqual({ ok: false, error: "forbidden" });

    const networkError = await fetchPrincipalSessions("p-1", async () => {
      throw new Error("network down");
    });
    expect(networkError.ok).toBe(false);
  });
});
