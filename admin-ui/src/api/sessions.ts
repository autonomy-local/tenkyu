import type { FetchLike } from "./principals";
import { requestJson } from "./request";

/** 主体に紐づくセッション（GET /admin/api/principals/:id/sessions の応答要素） */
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

export type FetchSessionsResult =
  | { ok: true; sessions: PrincipalSession[] }
  | { ok: false; error: string };

export type RevokeSessionResult =
  | { ok: true; revoked: boolean }
  | { ok: false; error: string };

/**
 * 主体のセッション一覧の口（GET /admin/api/principals/:id/sessions）を呼ぶ。
 * テストや開発時に fetcher を差し替えられる。
 */
export const fetchPrincipalSessions = async (
  principalId: string,
  fetcher: FetchLike = fetch,
): Promise<FetchSessionsResult> => {
  const id = principalId.trim();
  if (!id) {
    return { ok: false, error: "主体 ID を指定してください。" };
  }

  const res = await requestJson<{ sessions?: unknown }>(
    `/admin/api/principals/${encodeURIComponent(id)}/sessions`,
    { method: "GET" },
    "セッション一覧の取得に失敗しました",
    fetcher,
  );
  if (!res.ok) return res;

  const sessions = Array.isArray(res.data?.sessions)
    ? (res.data.sessions as PrincipalSession[])
    : [];
  return { ok: true, sessions };
};

/**
 * セッションの強制失効の口（POST /admin/api/sessions/:id/revoke）を呼ぶ。
 * テストや開発時に fetcher を差し替えられる。
 */
export const revokeSession = async (
  sessionId: string,
  fetcher: FetchLike = fetch,
): Promise<RevokeSessionResult> => {
  const id = sessionId.trim();
  if (!id) {
    return { ok: false, error: "セッション ID を指定してください。" };
  }

  const res = await requestJson<{ revoked?: unknown }>(
    `/admin/api/sessions/${encodeURIComponent(id)}/revoke`,
    { method: "POST" },
    "セッションの失効に失敗しました",
    fetcher,
  );
  if (!res.ok) return res;

  return { ok: true, revoked: res.data?.revoked === true };
};
