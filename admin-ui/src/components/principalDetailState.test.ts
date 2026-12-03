import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AdminIdentity } from "../api/identities";
import type { FetchLike } from "../api/principals";
import type { PrincipalSession } from "../api/sessions";
import { createPrincipalDetailState } from "./principalDetailState";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("createPrincipalDetailState", () => {
  it("無効化と失効の操作が差し替えた fetcher で POST を呼び、一覧と親通知を更新する", async () => {
    const calls: { url: string; method: string }[] = [];
    let currentIdentities: AdminIdentity[] = [
      {
        id: "id-1",
        provider: "email_code",
        created_at: 1_700_000_000,
        disabled_at: null,
      },
    ];
    let currentSessions: PrincipalSession[] = [
      {
        id: "sess-1",
        service: "engawa",
        amr: "email_code",
        auth_time: 1_700_000_000,
        created_at: 1_700_000_000,
        last_active_at: 1_700_000_100,
        expires_at: 2_000_000_000,
        revoked_at: null,
      },
    ];

    const fetcher: FetchLike = async (url, init) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method });

      if (url === "/admin/api/principals/p-1/identities" && method === "GET") {
        return jsonResponse({ identities: currentIdentities });
      }
      if (url === "/admin/api/principals/p-1/sessions" && method === "GET") {
        return jsonResponse({ sessions: currentSessions });
      }
      if (url === "/admin/api/identities/id-1/disable" && method === "POST") {
        currentIdentities = [
          { ...currentIdentities[0], disabled_at: 1_700_000_500 },
        ];
        return jsonResponse({ disabled: true });
      }
      if (url === "/admin/api/sessions/sess-1/revoke" && method === "POST") {
        currentSessions = [
          { ...currentSessions[0], revoked_at: 1_700_000_600 },
        ];
        return jsonResponse({ revoked: true });
      }
      return jsonResponse({ error: "not found" }, 404);
    };

    const notified: { principalId: string; identities: AdminIdentity[] }[] = [];

    await createRoot(async (dispose) => {
      try {
        const state = createPrincipalDetailState({
          getPrincipalId: () => "p-1",
          getFetcher: () => fetcher,
          onIdentitiesUpdated: (principalId, identities) => {
            notified.push({ principalId, identities });
          },
        });

        await state.loadAll("p-1");
        expect(state.identities()).toHaveLength(1);
        expect(state.sessions()).toHaveLength(1);

        await state.handleDisableIdentity("id-1");
        expect(state.identities()[0]?.disabled_at).toBe(1_700_000_500);
        expect(notified.at(-1)).toEqual({
          principalId: "p-1",
          identities: currentIdentities,
        });

        await state.handleRevokeSession("sess-1");
        expect(state.sessions()[0]?.revoked_at).toBe(1_700_000_600);

        expect(calls).toContainEqual({
          url: "/admin/api/identities/id-1/disable",
          method: "POST",
        });
        expect(calls).toContainEqual({
          url: "/admin/api/sessions/sess-1/revoke",
          method: "POST",
        });
      } finally {
        dispose();
      }
    });
  });

  it("一方の一覧取得が失敗しても、成功した一覧は反映しエラーを表示する", async () => {
    const fetcherIdentOkSessFail: FetchLike = async (url) => {
      if (url === "/admin/api/principals/p-1/identities") {
        return jsonResponse({
          identities: [
            {
              id: "id-1",
              provider: "email_code",
              created_at: 1_700_000_000,
              disabled_at: null,
            },
          ],
        });
      }
      return jsonResponse({ error: "sessions unavailable" }, 503);
    };

    await createRoot(async (dispose) => {
      try {
        const state = createPrincipalDetailState({
          getPrincipalId: () => "p-1",
          getFetcher: () => fetcherIdentOkSessFail,
        });

        await state.loadAll("p-1");
        expect(state.identities()).toHaveLength(1);
        expect(state.sessions()).toHaveLength(0);
        expect(state.error()).toBe("sessions unavailable");
      } finally {
        dispose();
      }
    });

    const fetcherIdentFailSessOk: FetchLike = async (url) => {
      if (url === "/admin/api/principals/p-1/identities") {
        return jsonResponse({ error: "identities unavailable" }, 503);
      }
      return jsonResponse({
        sessions: [
          {
            id: "sess-1",
            service: "engawa",
            amr: "email_code",
            auth_time: 1_700_000_000,
            created_at: 1_700_000_000,
            last_active_at: 1_700_000_100,
            expires_at: 2_000_000_000,
            revoked_at: null,
          },
        ],
      });
    };

    await createRoot(async (dispose) => {
      try {
        const state = createPrincipalDetailState({
          getPrincipalId: () => "p-1",
          getFetcher: () => fetcherIdentFailSessOk,
        });

        await state.loadAll("p-1");
        expect(state.identities()).toHaveLength(0);
        expect(state.sessions()).toHaveLength(1);
        expect(state.error()).toBe("identities unavailable");
      } finally {
        dispose();
      }
    });
  });

  it("古い loadAll の応答が遅れて返っても、失効後の最新セッション一覧を上書きしない", async () => {
    let resolveDelayedSessions!: (res: Response) => void;
    let sessionFetchCount = 0;

    const fetcher: FetchLike = async (url, init) => {
      const method = init?.method ?? "GET";
      if (url === "/admin/api/principals/p-1/identities") {
        return jsonResponse({ identities: [] });
      }
      if (url === "/admin/api/principals/p-1/sessions") {
        sessionFetchCount += 1;
        if (sessionFetchCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveDelayedSessions = resolve;
          });
        }
        return jsonResponse({
          sessions: [
            {
              id: "sess-1",
              service: "engawa",
              amr: "email_code",
              auth_time: 1_700_000_000,
              created_at: 1_700_000_000,
              last_active_at: 1_700_000_100,
              expires_at: 2_000_000_000,
              revoked_at: 1_700_000_999,
            },
          ],
        });
      }
      if (url === "/admin/api/sessions/sess-1/revoke" && method === "POST") {
        return jsonResponse({ revoked: true });
      }
      return jsonResponse({ error: "not found" }, 404);
    };

    await createRoot(async (dispose) => {
      try {
        const state = createPrincipalDetailState({
          getPrincipalId: () => "p-1",
          getFetcher: () => fetcher,
        });

        const slowLoad = state.loadAll("p-1");
        await state.handleRevokeSession("sess-1");
        expect(state.sessions()[0]?.revoked_at).toBe(1_700_000_999);

        resolveDelayedSessions(
          jsonResponse({
            sessions: [
              {
                id: "sess-1",
                service: "engawa",
                amr: "email_code",
                auth_time: 1_700_000_000,
                created_at: 1_700_000_000,
                last_active_at: 1_700_000_100,
                expires_at: 2_000_000_000,
                revoked_at: null,
              },
            ],
          }),
        );
        await slowLoad;

        expect(state.sessions()[0]?.revoked_at).toBe(1_700_000_999);
      } finally {
        dispose();
      }
    });
  });
});
