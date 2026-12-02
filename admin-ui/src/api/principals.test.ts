import assert from "node:assert/strict";
import test from "node:test";
import {
  type FetchLike,
  formatTimestamp,
  searchPrincipals,
} from "./principals.ts";

test("searchPrincipals: 内部 ID で口を呼んで検索結果を返す", async () => {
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
  assert.equal(calledUrl, "/admin/api/principals?id=p-1");
  assert.deepEqual(result, {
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

test("searchPrincipals: メールアドレスで口を呼んで検索結果を返す", async () => {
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
  assert.equal(calledUrl, "/admin/api/principals?email=alice%40example.org");
  assert.deepEqual(result, { ok: true, principals: [] });
});

test("searchPrincipals: 空文字・API エラー・通信エラー時は ok: false を返す", async () => {
  const emptyId = await searchPrincipals("id", "   ", async () => {
    throw new Error("should not be called");
  });
  assert.equal(emptyId.ok, false);

  const apiError = await searchPrincipals("id", "p-1", async () => {
    return new Response(JSON.stringify({ error: "不正な要求" }), {
      status: 400,
    });
  });
  assert.deepEqual(apiError, { ok: false, error: "不正な要求" });

  const networkError = await searchPrincipals("email", "a@b.c", async () => {
    throw new Error("network down");
  });
  assert.equal(networkError.ok, false);
});

test("formatTimestamp: UNIX エポック秒を日本時間の文字列にする", () => {
  const formatted = formatTimestamp(1_700_000_000);
  assert.match(formatted, /2023/);
});
