import { Hono } from "hono";
import { recordEvent } from "../events/record";
import { disable } from "../identities/index";
import type { AccessVariables } from "./access";

type Bindings = { DB: D1Database };

/**
 * 一覧に返す認証の手段。識別子（メールアドレスのハッシュ、uid など）は返さず、
 * 行の ID・手段の種類・日時だけを返す。
 */
export type PrincipalIdentity = {
  id: string;
  provider: string;
  created_at: number;
  disabled_at: number | null;
};

export type AdminIdentitiesOptions = {
  /** 今の時刻（UNIX エポック秒）。テストで差し替える */
  now?: () => number;
};

/**
 * 管理の口：主体の認証の手段の一覧と無効化（次-4b）。
 * - `GET /principals/:id/identities`：その主体の認証の手段を返す
 * - `POST /identities/:id/disable`：行の ID で認証の手段を無効化する。
 *   無効化したときだけ `disabled: true`、見つからない・すでに無効化されていれば `disabled: false`
 * Access の JWT（accessAuth）と管理用のホスト名（adminHostOnly）は、これを載せる側で前に付ける。
 */
export const adminIdentitiesRoutes = (options: AdminIdentitiesOptions = {}) => {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const routes = new Hono<{
    Bindings: Bindings;
    Variables: Partial<AccessVariables>;
  }>();

  routes.get("/principals/:id/identities", async (c) => {
    const { results } = await c.env.DB.prepare(
      "SELECT id, provider, created_at, disabled_at FROM identities WHERE sub = ? ORDER BY created_at, provider, id",
    )
      .bind(c.req.param("id"))
      .all<PrincipalIdentity>();
    return c.json({ identities: results });
  });

  routes.post("/identities/:id/disable", async (c) => {
    const disabled = await disable(c.env.DB, c.req.param("id"), { now });
    await recordEvent(c.env.DB, {
      type: "admin_action",
      principalId: c.get("accessIdentity")?.sub,
      service: "admin",
      result: disabled ? "success" : "failure",
      occurredAt: now(),
    });
    return c.json({ disabled });
  });

  return routes;
};
