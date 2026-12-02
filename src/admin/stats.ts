import { Hono } from "hono";

type Bindings = { DB: D1Database };

export type FirebaseOnlyStats = {
  count: number;
};

/**
 * 管理の口：統計（次-9b）。
 * - `GET /stats/firebase-only`：有効な Firebase 以外の手段を持たない主体の数を返す。
 * Access の JWT（accessAuth）と管理用のホスト名（adminHostOnly）は、これを載せる側で前に付ける。
 */
export const adminStatsRoutes = () => {
  const routes = new Hono<{ Bindings: Bindings }>();
  routes.get("/stats/firebase-only", async (c) => {
    const row = await c.env.DB.prepare(
      `SELECT COUNT(DISTINCT sub) AS count
       FROM identities AS f
       WHERE f.provider = 'firebase'
         AND f.disabled_at IS NULL
         AND NOT EXISTS (
           SELECT 1
           FROM identities AS other
           WHERE other.sub = f.sub
             AND other.provider != 'firebase'
             AND other.disabled_at IS NULL
         )`,
    ).first<{ count: number }>();
    return c.json<FirebaseOnlyStats>({ count: row?.count ?? 0 });
  });
  return routes;
};
