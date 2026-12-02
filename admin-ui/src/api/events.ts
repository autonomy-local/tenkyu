import { type FetchLike, formatTimestamp } from "./principals";

/** 管理 API（GET /admin/api/events）が返す認証・操作の記録1件 */
export type AdminEvent = {
  id: string;
  event_type: string;
  sub: string | null;
  service: string;
  amr: string | null;
  result: string;
  created_at: number;
};

/** 画面に表示する記録の行。入力の値（メールアドレスやコードなど）は含めない */
export type DisplayEvent = {
  id: string;
  occurredAt: string;
  eventType: string;
  sub: string;
  service: string;
  amr: string;
  result: string;
};

export type EventsFilter = {
  sub?: string;
  eventType?: string;
  result?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
};

export type FetchEventsResult =
  | { ok: true; events: AdminEvent[]; nextCursor: string | null }
  | { ok: false; error: string };

/** 絞り込みで選べる記録の種類 */
export const EVENT_TYPE_OPTIONS = [
  { value: "", label: "すべて" },
  { value: "admin_action", label: "運営者の操作 (admin_action)" },
  { value: "login", label: "ログイン (login)" },
  { value: "logout", label: "ログアウト (logout)" },
  { value: "code_issue", label: "コード発行 (code_issue)" },
  { value: "code_send", label: "コード送信 (code_send)" },
  { value: "code_verify", label: "コード照合 (code_verify)" },
  { value: "session_revoke", label: "セッション失効 (session_revoke)" },
  {
    value: "session_limit_exceeded",
    label: "同時上限超過 (session_limit_exceeded)",
  },
  { value: "session_timeout", label: "タイムアウト (session_timeout)" },
] as const;

/**
 * 日時入力文字列（datetime-local 等）を UNIX エポック秒に変換する。空文字は undefined。
 * オフセットのない日時文字列は、一覧表示（formatTimestamp）に合わせて日本時間（+09:00）として扱う。
 */
export const toEpochSeconds = (raw: string | undefined): number | undefined => {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  const hasOffset = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed);
  const normalized = hasOffset ? trimmed : `${trimmed}+09:00`;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) return undefined;
  return Math.floor(ms / 1000);
};

/** 記録1件を画面表示用の安全な形に整える（入力の値は落とす） */
export const toDisplayEvent = (event: AdminEvent): DisplayEvent => ({
  id: event.id,
  occurredAt: formatTimestamp(event.created_at),
  eventType: event.event_type,
  sub: event.sub ?? "—",
  service: event.service,
  amr: event.amr ?? "—",
  result: event.result,
});

/**
 * 記録の照会の口（GET /admin/api/events）を呼ぶ。
 * テストや開発時に fetcher を差し替えられる。
 */
export const fetchEvents = async (
  filter: EventsFilter = {},
  fetcher: FetchLike = fetch,
): Promise<FetchEventsResult> => {
  const params = new URLSearchParams();
  const sub = filter.sub?.trim();
  if (sub) params.set("sub", sub);
  if (filter.eventType) params.set("event_type", filter.eventType);
  if (filter.result) params.set("result", filter.result);

  const from = toEpochSeconds(filter.from);
  if (from !== undefined) params.set("from", String(from));
  const to = toEpochSeconds(filter.to);
  if (to !== undefined) params.set("to", String(to));

  if (filter.cursor) params.set("cursor", filter.cursor);
  if (filter.limit !== undefined) params.set("limit", String(filter.limit));

  const qs = params.toString();
  const url = qs ? `/admin/api/events?${qs}` : "/admin/api/events";

  let res: Response;
  try {
    res = await fetcher(url, {
      headers: { Accept: "application/json" },
    });
  } catch {
    return {
      ok: false,
      error: "通信に失敗しました。時間をおいてもう一度お試しください。",
    };
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, error: `応答を読み取れませんでした (${res.status})` };
  }

  if (!res.ok) {
    const message =
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof (data as { error: unknown }).error === "string"
        ? (data as { error: string }).error
        : `記録の取得に失敗しました (${res.status})`;
    return { ok: false, error: message };
  }

  const events =
    typeof data === "object" &&
    data !== null &&
    "events" in data &&
    Array.isArray((data as { events: unknown }).events)
      ? (data as { events: AdminEvent[] }).events
      : [];
  const nextCursor =
    typeof data === "object" &&
    data !== null &&
    "next_cursor" in data &&
    typeof (data as { next_cursor: unknown }).next_cursor === "string"
      ? (data as { next_cursor: string }).next_cursor
      : null;

  return { ok: true, events, nextCursor };
};
