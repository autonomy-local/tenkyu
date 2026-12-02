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
