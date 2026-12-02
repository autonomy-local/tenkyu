import solid from "@solidjs/vite-plugin";
import { vanillaExtractPlugin } from "@vanilla-extract/vite-plugin";
import { defineConfig, type Plugin } from "vite";

/** ローカル開発サーバー（vite admin-ui）で /admin/api/principals のモック応答を返す */
const devAdminApiMock = (): Plugin => ({
  name: "dev-admin-api-mock",
  configureServer(server) {
    server.middlewares.use("/admin/api/principals", (req, res, next) => {
      if (req.method !== "GET") return next();
      const url = new URL(req.url ?? "/", "http://localhost");
      const id = url.searchParams.get("id")?.trim();
      const email = url.searchParams.get("email")?.trim().toLowerCase();
      res.setHeader("Content-Type", "application/json; charset=utf-8");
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
                identities: [
                  {
                    provider: "email_code",
                    created_at: 1_700_000_000,
                    disabled_at: null,
                  },
                  {
                    provider: "passkey",
                    created_at: 1_700_050_000,
                    disabled_at: null,
                  },
                  {
                    provider: "firebase",
                    created_at: 1_699_900_000,
                    disabled_at: 1_700_100_000,
                  },
                ],
              },
            ]
          : [];
      res.statusCode = 200;
      res.end(JSON.stringify({ principals: match }));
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
