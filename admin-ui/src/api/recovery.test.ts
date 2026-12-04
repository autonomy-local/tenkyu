import { describe, expect, it } from "vitest";
import type { FetchLike } from "./principals";
import { issueAdminRecoveryCode } from "./recovery";

describe("issueAdminRecoveryCode", () => {
  it("POST /admin/api/principals/:id/recovery-codes を呼んで回復コードを返す", async () => {
    let calledUrl = "";
    let calledMethod = "";
    let calledBody = "";
    const fetcher: FetchLike = async (input, init) => {
      calledUrl = String(input);
      calledMethod = init?.method ?? "GET";
      calledBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          id: "rec-1",
          code: "ABCD-EFGH-JKLM-NPQR-STUV",
          expires_at: 1_700_086_400,
          document_type: "mynumber_card",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await issueAdminRecoveryCode("p-1", "mynumber_card", fetcher);
    expect(calledUrl).toBe("/admin/api/principals/p-1/recovery-codes");
    expect(calledMethod).toBe("POST");
    expect(JSON.parse(calledBody)).toEqual({ document_type: "mynumber_card" });
    expect(res).toEqual({
      ok: true,
      recoveryCode: {
        id: "rec-1",
        code: "ABCD-EFGH-JKLM-NPQR-STUV",
        expires_at: 1_700_086_400,
        document_type: "mynumber_card",
      },
    });
  });

  it("主体 ID が空のときは API を呼ばずにエラーを返す", async () => {
    const res = await issueAdminRecoveryCode("  ", "drivers_license");
    expect(res.ok).toBe(false);
  });
});
