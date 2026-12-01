import { Hono } from "hono";

type Bindings = { DB: D1Database };

/** 1回に返す記録の件数の既定と上限 */
export const EVENTS_DEFAULT_LIMIT = 50;
export const EVENTS_MAX_LIMIT = 200;

export type PrincipalEvent = {
  id: string;
  event_type: string;
  service: string;
  amr: string | null;
  result: string;
  created_at: number;
};

export type AdminEvent = PrincipalEvent & {
  sub: string | null;
};

const parseLimit = (raw: string | undefined): number => {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isNaN(parsed)
    ? EVENTS_DEFAULT_LIMIT
    : Math.min(Math.max(parsed, 1), EVENTS_MAX_LIMIT);
};

const parseEpochSeconds = (
  raw: string | undefined,
): number | null | "invalid" => {
  if (raw === undefined || raw === "") return null;
  if (!/^-?\d+$/.test(raw)) return "invalid";
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : "invalid";
};

const encodeCursor = (createdAt: number, id: string): string => {
  const bytes = new TextEncoder().encode(`${createdAt}:${id}`);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const decodeCursor = (
  raw: string,
): { createdAt: number; id: string } | null => {
  try {
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, "=");
    const bin = atob(padded);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const text = new TextDecoder().decode(bytes);
    const sep = text.indexOf(":");
    if (sep <= 0) return null;
    const tsRaw = text.slice(0, sep);
    const id = text.slice(sep + 1);
    if (!/^-?\d+$/.test(tsRaw) || id.length === 0) return null;
    const createdAt = Number(tsRaw);
    if (!Number.isSafeInteger(createdAt)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
};

/**
 * 管理の口：認証の記録の照会（今-19d、次-5a）。
 * - `GET /principals/:id/events?limit=`：その主体の auth_events を新しい順に返す。
 * - `GET /events?sub=&from=&to=&event_type=&result=&limit=&cursor=`：主体・期間・種類・結果で絞り込み、カーソルでページ送りする。
 * `limit` は 1〜200（既定 50）。範囲の外は上限・下限にそろえる。
 * Access の JWT（accessAuth）と管理用のホスト名（adminHostOnly）は、これを載せる側で前に付ける。
 */
export const principalEventsRoutes = () => {
  const routes = new Hono<{ Bindings: Bindings }>();
  routes.get("/principals/:id/events", async (c) => {
    const limit = parseLimit(c.req.query("limit"));
    const { results } = await c.env.DB.prepare(
      "SELECT id, event_type, service, amr, result, created_at FROM auth_events WHERE sub = ? ORDER BY created_at DESC, id DESC LIMIT ?",
    )
      .bind(c.req.param("id"), limit)
      .all<PrincipalEvent>();
    return c.json({ events: results, limit });
  });

  routes.get("/events", async (c) => {
    const limit = parseLimit(c.req.query("limit"));
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    const sub = c.req.query("sub");
    if (sub) {
      conditions.push("sub = ?");
      params.push(sub);
    }

    const eventType = c.req.query("event_type");
    if (eventType) {
      conditions.push("event_type = ?");
      params.push(eventType);
    }

    const result = c.req.query("result");
    if (result) {
      conditions.push("result = ?");
      params.push(result);
    }

    const from = parseEpochSeconds(c.req.query("from"));
    if (from === "invalid") {
      return c.json({ error: "invalid_from" }, 400);
    }
    if (from !== null) {
      conditions.push("created_at >= ?");
      params.push(from);
    }

    const to = parseEpochSeconds(c.req.query("to"));
    if (to === "invalid") {
      return c.json({ error: "invalid_to" }, 400);
    }
    if (to !== null) {
      conditions.push("created_at <= ?");
      params.push(to);
    }

    const cursorRaw = c.req.query("cursor");
    if (cursorRaw) {
      const cursor = decodeCursor(cursorRaw);
      if (!cursor) {
        return c.json({ error: "invalid_cursor" }, 400);
      }
      conditions.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }

    const where =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT id, event_type, sub, service, amr, result, created_at FROM auth_events ${where} ORDER BY created_at DESC, id DESC LIMIT ?`;
    const { results } = await c.env.DB.prepare(sql)
      .bind(...params, limit + 1)
      .all<AdminEvent>();

    const hasMore = results.length > limit;
    const events = hasMore ? results.slice(0, limit) : results;
    const last = events[events.length - 1];
    const next_cursor =
      hasMore && last ? encodeCursor(last.created_at, last.id) : null;

    return c.json({ events, limit, next_cursor });
  });

  return routes;
};

export const adminEventsRoutes = principalEventsRoutes;
