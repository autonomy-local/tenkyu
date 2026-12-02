import { Hono } from "hono";
import { type AdminHostBindings, adminHostOnly } from "./admin/host";
import {
  type AdminUiBindings,
  accessAuthFromEnv,
  serveAdminUi,
} from "./admin/ui";
import { purgeExpired, type RetentionEnv, retentionFromEnv } from "./retention";
import { auth } from "./routes/auth";
import { contract, identityContract } from "./routes/contract";

type Bindings = AdminHostBindings &
  AdminUiBindings &
  RetentionEnv & { DB: D1Database };

export const app = new Hono<{ Bindings: Bindings }>();

app.get("/healthz", (c) => {
  return c.text("ok");
});

// ログインの画面（src/routes/auth.ts）
app.route("/auth", auth);

// 各サービスが Service Binding で呼ぶ、検証とログアウトの口（src/routes/contract.ts、docs/contract.md）
app.route("/sessions", contract);

// 各サービスが Service Binding で呼ぶ、認証手段の事前登録の口（docs/contract.md の 1.4）
app.route("/identities", identityContract);

// 管理の口と管理画面は、管理用のホスト名の要求でだけ受け（src/admin/host.ts）、Access の JWT を確かめる（src/admin/ui.ts）
app.use("/admin/*", adminHostOnly(), accessAuthFromEnv());

// 管理画面（ビルドした admin-ui/）を返す。/admin/api/* は通り抜ける（src/admin/ui.ts）
app.use("/admin/*", serveAdminUi());

export default {
  fetch: app.fetch,
  // Cron Trigger（wrangler.toml の [triggers]）。期限を過ぎた行を消す
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      purgeExpired(
        env.DB,
        Math.floor(controller.scheduledTime / 1000),
        retentionFromEnv(env),
      ),
    );
  },
} satisfies ExportedHandler<Bindings>;
