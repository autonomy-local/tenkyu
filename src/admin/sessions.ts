import { Hono } from "hono";
import { SessionStore } from "../sessions/store";

type Bindings = { DB: D1Database };

/**
 * 一覧に返すセッション。`id` は D1 の行の ID（トークンの SHA-256 のハッシュ）で、平文のトークンではない。
 * 平文のトークンは D1 に置いていないので、一覧に出ることはない
 */
export type PrincipalSession = {
  id: string;
  service: string;
  amr: string;
  auth_time: number;
  created_at: number;
  last_active_at: number;
  expires_at: number;
  revoked_at: number | null;
};

export type AdminSessionsOptions = {
  /** 今の時刻（UNIX エポック秒）。テストで差し替える */
  now?: () => number;
};

/**
 * 管理の口：主体のセッションの一覧と強制の失効（今-19c）。
 * - `GET /principals/:id/sessions`：その主体のセッションを新しい順に返す（失効・期限切れのものも含む）
 * - `POST /sessions/:id/revoke`：行の ID でセッションを失効させる。失効させたときだけ `revoked: true`。
 *   見つからない、またはすでに失効していれば `revoked: false`
 * Access の JWT（accessAuth）と管理用のホスト名（adminHostOnly）は、これを載せる側で前に付ける。
 */
export const adminSessionsRoutes = (options: AdminSessionsOptions = {}) => {
  const routes = new Hono<{ Bindings: Bindings }>();
  routes.get("/principals/:id/sessions", async (c) => {
    const { results } = await c.env.DB.prepare(
      "SELECT id, service, amr, auth_time, created_at, last_active_at, expires_at, revoked_at FROM sessions WHERE sub = ? ORDER BY created_at DESC, id",
    )
      .bind(c.req.param("id"))
      .all<PrincipalSession>();
    return c.json({ sessions: results });
  });
  routes.post("/sessions/:id/revoke", async (c) => {
    const store = new SessionStore(c.env.DB, { now: options.now });
    const revoked = await store.revoke(c.req.param("id"));
    return c.json({ revoked });
  });
  return routes;
};
