import { Hono } from "hono";
import type { AuthAssurance } from "../contract";
import { recordEvent } from "../events/record";
import { isDocumentType } from "../recovery";
import { SessionStore } from "../sessions/store";
import type { AccessVariables } from "./access";

type Bindings = { DB: D1Database };

/**
 * 一覧に返すセッション。`id` は D1 の行の ID（トークンの SHA-384 のハッシュ。#330 より前に作った行は SHA-256）で、平文のトークンではない。
 * 平文のトークンは D1 に置いていないので、一覧に出ることはない
 */
export type PrincipalSession = {
  id: string;
  service: string;
  amr: string;
  assurance: AuthAssurance;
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
 * - `POST /sessions/:id/elevate`：対面確認の書類種類を受け取り、行の ID でセッションの段階を `'in_person'` に上げる（#305）。
 *   上げられたときだけ `elevated: true`。見つからない、失効済み、または期限切れなら `elevated: false`
 * Access の JWT（accessAuth）と管理用のホスト名（adminHostOnly）は、これを載せる側で前に付ける。
 */
export const adminSessionsRoutes = (options: AdminSessionsOptions = {}) => {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const routes = new Hono<{
    Bindings: Bindings;
    Variables: Partial<AccessVariables>;
  }>();
  routes.get("/principals/:id/sessions", async (c) => {
    const { results } = await c.env.DB.prepare(
      "SELECT id, service, amr, assurance, auth_time, created_at, last_active_at, expires_at, revoked_at FROM sessions WHERE sub = ? ORDER BY created_at DESC, id",
    )
      .bind(c.req.param("id"))
      .all<PrincipalSession>();
    await recordEvent(c.env.DB, {
      type: "admin_action",
      principalId: c.get("accessIdentity")?.sub,
      service: "admin",
      result: "success",
      occurredAt: now(),
    });
    return c.json({ sessions: results });
  });
  routes.post("/sessions/:id/revoke", async (c) => {
    const store = new SessionStore(c.env.DB, { now });
    const revoked = await store.revoke(c.req.param("id"));
    await recordEvent(c.env.DB, {
      type: "admin_action",
      principalId: c.get("accessIdentity")?.sub,
      service: "admin",
      result: revoked ? "success" : "failure",
      occurredAt: now(),
    });
    return c.json({ revoked });
  });
  routes.post("/sessions/:id/elevate", async (c) => {
    const verifiedBy = c.get("accessIdentity")?.sub;
    if (!verifiedBy) {
      return c.json({ error: "unauthorized" }, 401);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (typeof body !== "object" || body === null) {
      return c.json({ error: "invalid_request" }, 400);
    }

    const { document_type: documentType } = body as Record<string, unknown>;
    if (typeof documentType !== "string" || !isDocumentType(documentType)) {
      return c.json({ error: "invalid_document_type" }, 400);
    }

    const store = new SessionStore(c.env.DB, { now });
    const elevated = await store.elevateAssurance(c.req.param("id"), {
      verifiedBy,
      documentType,
    });
    await recordEvent(c.env.DB, {
      type: "admin_action",
      principalId: verifiedBy,
      service: "admin",
      result: elevated ? "success" : "failure",
      occurredAt: now(),
    });
    return c.json({ elevated });
  });
  return routes;
};
