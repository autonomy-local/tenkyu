import { describe, expect, it } from "vitest";
import {
  type AdminEvent,
  fetchEvents,
  toDisplayEvent,
  toEpochSeconds,
} from "./events";
import type { FetchLike } from "./principals";

describe("admin-ui events API client", () => {
  it("絞り込み条件（主体・期間・種類・結果・カーソル）を口に渡して記録を取得する", async () => {
    let calledUrl = "";
    const mockFetch: FetchLike = async (url) => {
      calledUrl = url;
      return new Response(
        JSON.stringify({
          events: [
            {
              id: "ev-1",
              event_type: "admin_action",
              sub: "p-1",
              service: "admin",
              amr: null,
              result: "success",
              created_at: 1_700_000_000,
            },
          ],
          limit: 50,
          next_cursor: "cur-2",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const result = await fetchEvents(
      {
        sub: " p-1 ",
        eventType: "admin_action",
        result: "success",
        from: "1700000000",
        to: "1700100000",
        cursor: "cur-1",
      },
      mockFetch,
    );

    expect(calledUrl).toBe(
      "/admin/api/events?sub=p-1&event_type=admin_action&result=success&from=1700000000&to=1700100000&cursor=cur-1",
    );
    expect(result).toEqual({
      ok: true,
      events: [
        {
          id: "ev-1",
          event_type: "admin_action",
          sub: "p-1",
          service: "admin",
          amr: null,
          result: "success",
          created_at: 1_700_000_000,
        },
      ],
      nextCursor: "cur-2",
    });
  });

  it("画面表示用の整形結果に入力の値（コードやメールアドレスなど）が含まれない", () => {
    const rawWithExtra = {
      id: "ev-99",
      event_type: "code_verify",
      sub: "p-1",
      service: "engawa",
      amr: "email_code",
      result: "failure",
      created_at: 1_700_000_000,
      email: "secret-alice@example.org",
      code: "123456",
      input: "raw-otp-value",
    } as AdminEvent & Record<string, unknown>;

    const display = toDisplayEvent(rawWithExtra);
    const serialized = JSON.stringify(display);

    expect(display.eventType).toBe("code_verify");
    expect(display.sub).toBe("p-1");
    expect(serialized).not.toContain("secret-alice@example.org");
    expect(serialized).not.toContain("123456");
    expect(serialized).not.toContain("raw-otp-value");
  });

  it("API エラー・通信エラー時は ok: false を返す", async () => {
    const apiError = await fetchEvents({}, async () => {
      return new Response(JSON.stringify({ error: "invalid_from" }), {
        status: 400,
      });
    });
    expect(apiError).toEqual({ ok: false, error: "invalid_from" });

    const networkError = await fetchEvents({}, async () => {
      throw new Error("network down");
    });
    expect(networkError.ok).toBe(false);
  });

  it("日時文字列を UNIX エポック秒に変換する", () => {
    expect(toEpochSeconds("")).toBeUndefined();
    expect(toEpochSeconds("1700000000")).toBe(1_700_000_000);
    expect(toEpochSeconds("2023-11-14T22:13:20Z")).toBe(1_700_000_000);
    // オフセットのない datetime-local 文字列は日本時間（+09:00）として扱う
    expect(toEpochSeconds("2023-11-15T07:13:20")).toBe(1_700_000_000);
  });
});
