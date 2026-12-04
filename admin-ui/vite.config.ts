import solid from "@solidjs/vite-plugin";
import { vanillaExtractPlugin } from "@vanilla-extract/vite-plugin";
import { defineConfig, type Plugin } from "vite";

/** ローカル開発サーバー（vite admin-ui）で管理 API のモック応答を返す */
const devAdminApiMock = (): Plugin => ({
  name: "dev-admin-api-mock",
  configureServer(server) {
    const mockIdentities: Record<
      string,
      {
        id: string;
        provider: string;
        created_at: number;
        disabled_at: number | null;
      }[]
    > = {
      "p-1": [
        {
          id: "id-email-1",
          provider: "email_code",
          created_at: 1_700_000_000,
          disabled_at: null,
        },
        {
          id: "id-passkey-1",
          provider: "passkey",
          created_at: 1_700_050_000,
          disabled_at: null,
        },
        {
          id: "id-firebase-1",
          provider: "firebase",
          created_at: 1_699_900_000,
          disabled_at: 1_700_100_000,
        },
      ],
    };

    const mockSessions: Record<
      string,
      {
        id: string;
        service: string;
        amr: string;
        auth_time: number;
        created_at: number;
        last_active_at: number;
        expires_at: number;
        revoked_at: number | null;
      }[]
    > = {
      "p-1": [
        {
          id: "sess-engawa-active-01",
          service: "engawa",
          amr: "passkey",
          auth_time: 1_700_110_000,
          created_at: 1_700_110_000,
          last_active_at: 1_700_120_000,
          expires_at: 2_000_000_000,
          revoked_at: null,
        },
        {
          id: "sess-bunko-active-02",
          service: "bunko",
          amr: "email_code",
          auth_time: 1_700_100_000,
          created_at: 1_700_100_000,
          last_active_at: 1_700_105_000,
          expires_at: 2_000_000_000,
          revoked_at: null,
        },
        {
          id: "sess-engawa-revoked-03",
          service: "engawa",
          amr: "email_code",
          auth_time: 1_700_050_000,
          created_at: 1_700_050_000,
          last_active_at: 1_700_060_000,
          expires_at: 1_700_200_000,
          revoked_at: 1_700_080_000,
        },
      ],
    };

    server.middlewares.use("/admin/api/principals", (req, res, next) => {
      if (req.method === "POST") {
        const url = new URL(req.url ?? "/", "http://localhost");
        const recoveryMatch = url.pathname.match(/^\/([^/]+)\/recovery-codes$/);
        if (recoveryMatch) {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              id: "rec-mock-1",
              code: "ABCD-EFGH-JKLM-NPQR-STUV",
              expires_at: Math.floor(Date.now() / 1000) + 86400,
              document_type: "mynumber_card",
            }),
          );
          return;
        }
        return next();
      }
      if (req.method !== "GET") return next();
      const url = new URL(req.url ?? "/", "http://localhost");
      res.setHeader("Content-Type", "application/json; charset=utf-8");

      const identitiesMatch = url.pathname.match(/^\/([^/]+)\/identities$/);
      if (identitiesMatch) {
        const sub = decodeURIComponent(identitiesMatch[1]);
        res.statusCode = 200;
        res.end(JSON.stringify({ identities: mockIdentities[sub] ?? [] }));
        return;
      }

      const sessionsMatch = url.pathname.match(/^\/([^/]+)\/sessions$/);
      if (sessionsMatch) {
        const sub = decodeURIComponent(sessionsMatch[1]);
        res.statusCode = 200;
        res.end(JSON.stringify({ sessions: mockSessions[sub] ?? [] }));
        return;
      }

      if (url.pathname !== "/") return next();

      const id = url.searchParams.get("id")?.trim();
      const email = url.searchParams.get("email")?.trim().toLowerCase();
      if ((!id && !email) || (id && email)) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: "id か email のどちらか1つを指定してください",
          }),
        );
        return;
      }
      const match =
        id === "p-1" || email === "alice@example.org"
          ? [
              {
                id: "p-1",
                identities: mockIdentities["p-1"].map(
                  ({ provider, created_at, disabled_at }) => ({
                    provider,
                    created_at,
                    disabled_at,
                  }),
                ),
              },
            ]
          : [];
      res.statusCode = 200;
      res.end(JSON.stringify({ principals: match }));
    });

    server.middlewares.use("/admin/api/identities", (req, res, next) => {
      if (req.method !== "POST") return next();
      const url = new URL(req.url ?? "/", "http://localhost");
      const match = url.pathname.match(/^\/([^/]+)\/disable$/);
      if (!match) return next();
      const targetId = decodeURIComponent(match[1]);
      let disabled = false;
      const now = Math.floor(Date.now() / 1000);
      for (const list of Object.values(mockIdentities)) {
        const item = list.find((i) => i.id === targetId);
        if (item && item.disabled_at === null) {
          item.disabled_at = now;
          disabled = true;
        }
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.statusCode = 200;
      res.end(JSON.stringify({ disabled }));
    });

    server.middlewares.use("/admin/api/sessions", (req, res, next) => {
      if (req.method !== "POST") return next();
      const url = new URL(req.url ?? "/", "http://localhost");
      const match = url.pathname.match(/^\/([^/]+)\/revoke$/);
      if (!match) return next();
      const targetId = decodeURIComponent(match[1]);
      let revoked = false;
      const now = Math.floor(Date.now() / 1000);
      for (const list of Object.values(mockSessions)) {
        const item = list.find((s) => s.id === targetId);
        if (item && item.revoked_at === null) {
          item.revoked_at = now;
          revoked = true;
        }
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.statusCode = 200;
      res.end(JSON.stringify({ revoked }));
    });

    const mockEvents = [
      {
        id: "ev-5",
        event_type: "admin_action",
        sub: "p-1",
        service: "admin",
        amr: null,
        result: "success",
        created_at: 1_700_120_000,
      },
      {
        id: "ev-4",
        event_type: "login",
        sub: "p-1",
        service: "engawa",
        amr: "passkey",
        result: "success",
        created_at: 1_700_110_000,
      },
      {
        id: "ev-3",
        event_type: "code_verify",
        sub: "p-2",
        service: "bunko",
        amr: "email_code",
        result: "failure",
        created_at: 1_700_100_000,
      },
      {
        id: "ev-2",
        event_type: "code_issue",
        sub: null,
        service: "bunko",
        amr: "email_code",
        result: "success",
        created_at: 1_700_090_000,
      },
      {
        id: "ev-1",
        event_type: "session_revoke",
        sub: "p-1",
        service: "engawa",
        amr: null,
        result: "success",
        created_at: 1_700_080_000,
      },
    ];

    server.middlewares.use("/admin/api/events", (req, res, next) => {
      if (req.method !== "GET") return next();
      const url = new URL(req.url ?? "/", "http://localhost");
      const sub = url.searchParams.get("sub")?.trim();
      const eventType = url.searchParams.get("event_type")?.trim();
      const result = url.searchParams.get("result")?.trim();
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");

      let filtered = mockEvents;
      if (sub) filtered = filtered.filter((e) => e.sub === sub);
      if (eventType) {
        filtered = filtered.filter((e) => e.event_type === eventType);
      }
      if (result) filtered = filtered.filter((e) => e.result === result);
      if (from) {
        const fromNum = Number(from);
        if (!Number.isNaN(fromNum)) {
          filtered = filtered.filter((e) => e.created_at >= fromNum);
        }
      }
      if (to) {
        const toNum = Number(to);
        if (!Number.isNaN(toNum)) {
          filtered = filtered.filter((e) => e.created_at <= toNum);
        }
      }

      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          events: filtered,
          limit: 50,
          next_cursor: null,
        }),
      );
    });
  },
});

export default defineConfig({
  plugins: [solid(), vanillaExtractPlugin(), devAdminApiMock()],
  // Worker は管理用のホスト名の /admin/* でだけ返す（src/admin/ui.ts の ADMIN_UI_BASE）
  base: "/admin/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
